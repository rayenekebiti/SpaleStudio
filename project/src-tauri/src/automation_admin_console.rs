use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    fs::{File, OpenOptions},
    io::Read,
    path::{Component, Path, PathBuf, Prefix},
    time::{Duration, Instant},
};

const MAX_EXE: u64 = 128 * 1024 * 1024;
const EFFECT: &str = "Request a separate visible administrator console through the normal Windows runas/UAC broker. Windows may require human consent or credentials, or deny the request under its policy. Only the fixed built-in shell and fixed startup switches are requested; no command, script, profile, credential or Agent Access connection is supplied. The working folder is a request, not a verified post-elevation directory. Windows/user environment, shell libraries and OS configuration remain the Windows launch authority. After the request is issued, its UAC prompt and any resulting console are independent of Studio: grant revocation, expiry, project closure or app exit do not cancel or close them. The human user controls and closes the console. Windows accepting the request does not prove elevation, visible UI or completed work.";

fn hash(value: &Value) -> String {
    Sha256::digest(value.to_string().as_bytes())
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}
fn field<'a>(input: &'a Value, key: &str) -> Result<&'a str, String> {
    input[key]
        .as_str()
        .filter(|s| !s.is_empty() && s.len() <= 2048 && !s.chars().any(char::is_control))
        .ok_or_else(|| format!("Invalid administrator-console {key}"))
}
fn validate(name: &str, input: &Value) -> Result<(), String> {
    let keys: &[&str] = match name {
        "terminal_admin_console_plan" => &["path", "shell"],
        "terminal_admin_console_open" => &["path", "shell", "expectedRevision"],
        _ => return Err("Unsupported administrator-console operation".into()),
    };
    if input
        .as_object()
        .is_none_or(|o| o.len() != keys.len() || o.keys().any(|k| !keys.contains(&k.as_str())))
    {
        return Err("Administrator console accepts only its folder, fixed shell and exact review revision; no executable, command, environment or credential".into());
    }
    ordinary_path(Path::new(field(input, "path")?))?;
    recipe(field(input, "shell")?)?;
    if name == "terminal_admin_console_open" {
        let revision = field(input, "expectedRevision")?;
        if revision.len() != 64 || !revision.bytes().all(|c| c.is_ascii_hexdigit()) {
            return Err("The complete administrator-console plan revision is required".into());
        }
    }
    Ok(())
}
pub fn handles(name: &str) -> bool {
    matches!(
        name,
        "terminal_admin_console_plan" | "terminal_admin_console_open"
    )
}
fn recipe(shell: &str) -> Result<(&'static str, &'static str), String> {
    match shell {
        "cmd" => Ok(("cmd.exe", "/d")),
        "windows-powershell" => Ok((
            "WindowsPowerShell\\v1.0\\powershell.exe",
            "-NoProfile -NoLogo -NoExit",
        )),
        _ => Err("Choose only cmd or windows-powershell; configured shells and PowerShell 7 are not this fixed operation".into()),
    }
}
fn ordinary_path(path: &Path) -> Result<(), String> {
    let text = path.to_string_lossy();
    if !path.is_absolute()
        || text.len() > 2048
        || text.chars().any(char::is_control)
        || text
            .split(['/', '\\'])
            .any(|part| part == "." || part == ".." || part.ends_with(['.', ' ']))
        || path.components().any(|part| match part {
            Component::Prefix(p) => !matches!(p.kind(), Prefix::Disk(_)),
            Component::RootDir => false,
            Component::Normal(p) => p.to_string_lossy().contains(':'),
            _ => true,
        })
    {
        return Err("Administrator console requires an ordinary absolute local Windows folder without traversal, streams or device paths".into());
    }
    Ok(())
}
fn identity(file: &File, directory: bool) -> Result<Value, String> {
    use std::os::windows::io::AsRawHandle;
    use windows::Win32::{
        Foundation::HANDLE,
        Storage::FileSystem::{GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION},
    };
    let metadata = file
        .metadata()
        .map_err(|_| "Cannot inspect administrator-console identity")?;
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    unsafe { GetFileInformationByHandle(HANDLE(file.as_raw_handle()), &mut info) }
        .map_err(|_| "Cannot identify administrator-console path")?;
    if info.dwFileAttributes & 0x400 != 0
        || (directory && !metadata.is_dir())
        || (!directory && !metadata.is_file())
    {
        return Err(
            "Administrator-console paths must be ordinary files/folders without reparse points"
                .into(),
        );
    }
    Ok(json!([
        info.dwVolumeSerialNumber,
        info.nFileIndexHigh,
        info.nFileIndexLow
    ]))
}
struct HeldExecutable {
    review: Value,
    file: PathBuf,
    _file: File,
    _parents: Vec<File>,
}
fn hold_executable(path: &Path) -> Result<HeldExecutable, String> {
    use std::os::windows::fs::OpenOptionsExt;
    ordinary_path(path)?;
    let parents = crate::automation_browser::lock_directory(
        path.parent().ok_or("Missing fixed Windows shell parent")?,
    )?;
    let mut file = OpenOptions::new()
        .read(true)
        .share_mode(1)
        .custom_flags(0x00200000)
        .open(path)
        .map_err(|_| "The fixed Windows shell is busy or unavailable")?;
    let id = identity(&file, false)?;
    let length = file
        .metadata()
        .map_err(|_| "Cannot inspect fixed Windows shell")?
        .len();
    if length < 2 || length > MAX_EXE {
        return Err("The fixed Windows shell exceeds its bounded executable format".into());
    }
    let mut digest = Sha256::new();
    let mut buffer = [0u8; 65536];
    let mut read = 0u64;
    let start = Instant::now();
    loop {
        if start.elapsed() > Duration::from_secs(10) {
            return Err("Fixed Windows shell verification exceeded ten seconds".into());
        }
        let n = file
            .read(&mut buffer)
            .map_err(|_| "Cannot read held Windows shell")?;
        if n == 0 {
            break;
        }
        if read == 0 && !buffer[..n].starts_with(b"MZ") {
            return Err("The fixed Windows shell is not a native Windows executable".into());
        }
        read += n as u64;
        if read > MAX_EXE {
            return Err("Fixed Windows shell exceeds its size limit".into());
        }
        digest.update(&buffer[..n]);
    }
    if read != length {
        return Err("Fixed Windows shell changed during review".into());
    }
    let canonical = dunce::canonicalize(path).map_err(|_| "Cannot resolve held Windows shell")?;
    let sha256: String = digest
        .finalize()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    Ok(HeldExecutable {
        review: json!({"path":canonical,"identity":id,"bytes":length,"sha256":sha256}),
        file: canonical,
        _file: file,
        _parents: parents,
    })
}
#[derive(Clone, Debug, PartialEq, Eq)]
struct Authority {
    account: String,
    generation: u64,
}
fn authority() -> Result<Authority, String> {
    Ok(Authority {
        account: crate::automation::current_account_binding().ok_or(
            "A verified signed-in Studio account is required for an administrator-console request",
        )?,
        generation: crate::lifetime::project_generation()?,
    })
}
fn scope(path: &str, root: &str) -> Result<(), String> {
    crate::automation_teleport::provider_execution_scope(path, root)
        .map_err(|_| "Administrator console requires an existing folder inside the approved root with full saved execution trust; read-only access is insufficient".into())
}
fn system_directory() -> Result<PathBuf, String> {
    use std::os::windows::ffi::OsStringExt;
    use windows::Win32::System::SystemInformation::GetSystemDirectoryW;
    let mut buffer = [0u16; 32768];
    let size = unsafe { GetSystemDirectoryW(Some(&mut buffer)) } as usize;
    if size == 0 || size >= buffer.len() {
        return Err("Windows could not identify its fixed system directory".into());
    }
    Ok(PathBuf::from(std::ffi::OsString::from_wide(
        &buffer[..size],
    )))
}
struct Prepared {
    review: Value,
    authority: Authority,
    cwd: PathBuf,
    parameters: &'static str,
    executable: HeldExecutable,
    _folders: Vec<File>,
}
fn prepare_at(
    shell: &str,
    path: &str,
    root: &str,
    system: &Path,
    who: Authority,
    scope_check: impl Fn(&str, &str) -> Result<(), String>,
) -> Result<Prepared, String> {
    ordinary_path(Path::new(path))?;
    ordinary_path(Path::new(root))?;
    let (relative, parameters) = recipe(shell)?;
    scope_check(path, root)?;
    let mut folders = crate::automation_browser::lock_directory(Path::new(root))?;
    let root_id = identity(
        folders.last().ok_or("Missing approved root identity")?,
        true,
    )?;
    folders.extend(crate::automation_browser::lock_directory(Path::new(path))?);
    let cwd_id = identity(
        folders.last().ok_or("Missing console folder identity")?,
        true,
    )?;
    let cwd = dunce::canonicalize(path).map_err(|_| "Cannot resolve held console folder")?;
    let root_path =
        dunce::canonicalize(root).map_err(|_| "Cannot resolve approved console root")?;
    if !cwd.starts_with(&root_path) {
        return Err("Console folder escaped its approved root".into());
    }
    let executable = hold_executable(&system.join(relative))?;
    scope_check(cwd.to_str().ok_or("Console folder must be Unicode")?, root)?;
    let mut review = json!({"shell":shell,"path":cwd,"rootPath":root_path,
        "folderIdentity":cwd_id,"rootIdentity":root_id,"executable":executable.review,
        "verb":"runas","parameters":parameters,"display":"normal-visible-window",
        "authorityRevision":hash(&json!([who.account, who.generation, root_path])),
        "effects":EFFECT,"workingDirectoryVerified":false,"elevationVerified":false,
        "startupPolicy":if shell=="cmd" {"Registry AutoRun disabled with /d"} else {"Profiles disabled with -NoProfile"},
        "executionBoundary":"The exact executable and ancestor identities are pinned through the OS request. This does not pin every Windows library or override UAC policy, inherited OS environment or security software. PowerShell may load interactive modules such as PSReadLine from its existing configuration even with profiles disabled. No automation terminal or control channel is created."});
    review["revision"] = json!(hash(&review));
    Ok(Prepared {
        review,
        authority: who,
        cwd,
        parameters,
        executable,
        _folders: folders,
    })
}
fn prepare(input: &Value, root: &str) -> Result<Prepared, String> {
    let who = authority()?;
    let prepared = prepare_at(
        field(input, "shell")?,
        field(input, "path")?,
        root,
        &system_directory()?,
        who.clone(),
        scope,
    )?;
    if authority()? != who {
        return Err("Account or project changed during console review".into());
    }
    Ok(prepared)
}
fn checked_request(
    prepared: &Prepared,
    input: &Value,
    review: &Value,
    admit: impl FnOnce() -> Result<(), String>,
    launch: impl FnOnce(&Prepared) -> Result<RequestOutcome, String>,
) -> Result<Value, String> {
    if prepared.review != *review || input["expectedRevision"] != review["revision"] {
        return Err("Administrator-console folder, shell, account or project changed; request a fresh plan and approval".into());
    }
    admit()?;
    let outcome = launch(prepared)?;
    Ok(
        json!({"outcome":match outcome {RequestOutcome::Requested=>"requested",RequestOutcome::Cancelled=>"cancelled",RequestOutcome::Unconfirmed=>"unconfirmed"},
        "requestAccepted":match outcome {RequestOutcome::Requested=>Some(true),RequestOutcome::Cancelled=>Some(false),RequestOutcome::Unconfirmed=>None},
        "cancelled":matches!(outcome,RequestOutcome::Cancelled),
        "elevationVerified":false,"workingDirectoryVerified":false,"completionVerified":false,
        "automationAttached":false,"shell":review["shell"],"requestedWorkingDirectory":prepared.cwd,
        "note":match outcome {
            RequestOutcome::Requested=>"Windows accepted the runas request. Elevation, the visible console, its directory and any manual commands were not observed. The console is independent of Studio and must be closed by the user.",
            RequestOutcome::Cancelled=>"Windows reported that the request was cancelled. No retry was attempted.",
            RequestOutcome::Unconfirmed=>"Windows did not confirm acceptance of the request. It may have been denied or failed. No retry or alternative launch was attempted; inspect Windows before requesting again."}}),
    )
}
#[derive(Clone, Copy)]
enum RequestOutcome {
    Requested,
    Cancelled,
    Unconfirmed,
}
fn os_outcome(error: Option<u32>) -> RequestOutcome {
    match error {
        None => RequestOutcome::Requested,
        Some(1223) => RequestOutcome::Cancelled,
        _ => RequestOutcome::Unconfirmed,
    }
}
struct Apartment;
impl Apartment {
    fn open() -> Result<Self, String> {
        use windows061::Win32::System::Com::{
            CoInitializeEx, COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE,
        };
        unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE) }
            .ok()
            .map_err(|_| {
                "Cannot initialize the Windows administrator-console request on this worker"
            })?;
        Ok(Self)
    }
}
impl Drop for Apartment {
    fn drop(&mut self) {
        unsafe {
            windows061::Win32::System::Com::CoUninitialize();
        }
    }
}
fn launch(prepared: &Prepared) -> Result<RequestOutcome, String> {
    use std::os::windows::ffi::OsStrExt;
    use windows::{
        core::PCWSTR,
        Win32::UI::Shell::{
            ShellExecuteExW, SEE_MASK_FLAG_NO_UI, SEE_MASK_NOASYNC, SHELLEXECUTEINFOW,
        },
    };
    let wide = |value: &std::ffi::OsStr| value.encode_wide().chain(Some(0)).collect::<Vec<_>>();
    let verb = wide(std::ffi::OsStr::new("runas"));
    let file = wide(prepared.executable.file.as_os_str());
    let args = wide(std::ffi::OsStr::new(prepared.parameters));
    let cwd = wide(prepared.cwd.as_os_str());
    let mut info = SHELLEXECUTEINFOW {
        cbSize: std::mem::size_of::<SHELLEXECUTEINFOW>() as u32,
        fMask: SEE_MASK_NOASYNC | SEE_MASK_FLAG_NO_UI,
        lpVerb: PCWSTR(verb.as_ptr()),
        lpFile: PCWSTR(file.as_ptr()),
        lpParameters: PCWSTR(args.as_ptr()),
        lpDirectory: PCWSTR(cwd.as_ptr()),
        nShow: 1,
        ..Default::default()
    };
    let error = unsafe { ShellExecuteExW(&mut info) }.err().map(|error| {
        let code = error.code().0 as u32;
        if code & 0xffff0000 == 0x80070000 {
            code & 0xffff
        } else {
            u32::MAX
        }
    });
    Ok(os_outcome(error))
}
pub fn preflight(name: &str, input: &Value, root: &str) -> Result<Value, String> {
    validate(name, input)?;
    let prepared = prepare(input, root)?;
    if name == "terminal_admin_console_open"
        && input["expectedRevision"] != prepared.review["revision"]
    {
        return Err("Administrator-console plan changed; read a fresh plan before approval".into());
    }
    Ok(prepared.review)
}
pub fn execute(
    session: &str,
    name: &str,
    input: &Value,
    root: &str,
    review: &Value,
) -> Result<Value, String> {
    validate(name, input)?;
    let prepared = prepare(input, root)?;
    if prepared.review != *review {
        return Err("Administrator-console review changed before execution".into());
    }
    if name == "terminal_admin_console_plan" {
        return Ok(prepared.review);
    }
    let _apartment = Apartment::open()?;
    checked_request(
        &prepared,
        input,
        review,
        || {
            scope(
                prepared
                    .cwd
                    .to_str()
                    .ok_or("Console folder must be Unicode")?,
                root,
            )?;
            if authority()? != prepared.authority
                || !crate::automation::native_action_active(session)
            {
                return Err("Administrator-console authority expired, was revoked, or changed before the OS request".into());
            }
            Ok(())
        },
        launch,
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    struct Fixture(PathBuf);
    impl Fixture {
        fn new() -> Self {
            let root = std::env::temp_dir()
                .join(format!("spale-admin-console-{}", crate::core::new_uuid()));
            std::fs::create_dir_all(root.join("System32/WindowsPowerShell/v1.0")).unwrap();
            std::fs::create_dir_all(root.join("project/space & apostrophe's")).unwrap();
            for file in [
                "System32/cmd.exe",
                "System32/WindowsPowerShell/v1.0/powershell.exe",
            ] {
                std::fs::write(root.join(file), b"MZsynthetic-executable-never-launched").unwrap();
            }
            Self(root)
        }
        fn root(&self) -> String {
            self.0.join("project").to_string_lossy().into_owned()
        }
        fn cwd(&self) -> String {
            self.0
                .join("project/space & apostrophe's")
                .to_string_lossy()
                .into_owned()
        }
        fn prepare(&self, shell: &str, who: Authority) -> Result<Prepared, String> {
            prepare_at(
                shell,
                &self.cwd(),
                &self.root(),
                &self.0.join("System32"),
                who,
                |_, _| Ok(()),
            )
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            let parent = dunce::canonicalize(std::env::temp_dir()).unwrap();
            let path = dunce::canonicalize(&self.0).unwrap();
            assert_eq!(path.parent(), Some(parent.as_path()));
            assert!(path
                .file_name()
                .unwrap()
                .to_string_lossy()
                .starts_with("spale-admin-console-"));
            std::fs::remove_dir_all(path).unwrap();
        }
    }
    fn who() -> Authority {
        Authority {
            account: "synthetic-account-binding".into(),
            generation: 7,
        }
    }
    fn input(p: &Prepared) -> Value {
        json!({"shell":p.review["shell"],"path":p.cwd,"expectedRevision":p.review["revision"]})
    }
    #[test]
    fn automation_admin_console_closed_inputs_and_fixed_arguments() {
        let fixture = Fixture::new();
        for shell in ["cmd", "windows-powershell"] {
            let p = fixture.prepare(shell, who()).unwrap();
            validate("terminal_admin_console_open", &input(&p)).unwrap();
            assert_eq!(
                p.parameters,
                if shell == "cmd" {
                    "/d"
                } else {
                    "-NoProfile -NoLogo -NoExit"
                }
            );
            assert!(!p.parameters.contains("apostrophe"));
            assert!(!p.review.to_string().contains("synthetic-account-binding"));
            for key in [
                "command",
                "executable",
                "env",
                "password",
                "profile",
                "encodedCommand",
                "args",
            ] {
                let mut bad = input(&p);
                bad[key] = json!("forbidden");
                assert!(validate("terminal_admin_console_open", &bad).is_err());
            }
        }
        for shell in [
            "pwsh",
            "powershell",
            "cmd /c whoami",
            "C:\\Windows\\cmd.exe",
        ] {
            assert!(recipe(shell).is_err());
        }
        for path in [
            r"\\server\share",
            r"\\?\C:\project",
            r"C:\project\..\other",
            r"C:\project\file:stream",
            r"C:\project.\child",
            "relative",
        ] {
            assert!(ordinary_path(Path::new(path)).is_err(), "{path}");
        }
    }
    #[test]
    fn automation_admin_console_identity_and_authority_bind_exact_review() {
        let f = Fixture::new();
        let alias = f.0.join("cmd-hardlink-alias.exe");
        std::fs::hard_link(f.0.join("System32/cmd.exe"), &alias).unwrap();
        let first = f.prepare("cmd", who()).unwrap();
        assert!(std::fs::hard_link(
            f.0.join("System32/cmd.exe"),
            f.0.join("unreviewed-late-alias.exe")
        )
        .is_err());
        let revision = first.review["revision"].clone();
        assert_eq!(
            revision,
            f.prepare("cmd", who()).unwrap().review["revision"]
        );
        let mut changed = who();
        changed.account = "different-account".into();
        assert_ne!(
            revision,
            f.prepare("cmd", changed).unwrap().review["revision"]
        );
        let mut changed = who();
        changed.generation += 1;
        assert_ne!(
            revision,
            f.prepare("cmd", changed).unwrap().review["revision"]
        );
        assert_ne!(
            revision,
            f.prepare("windows-powershell", who()).unwrap().review["revision"]
        );
        assert!(std::fs::write(f.0.join("System32/cmd.exe"), b"MZchanged").is_err());
        assert!(std::fs::write(&alias, b"MZchanged-through-alias").is_err());
        assert!(std::fs::rename(f.cwd(), f.0.join("moved-folder")).is_err());
        drop(first);
        std::fs::write(
            f.0.join("System32/cmd.exe"),
            b"MZchanged-after-guard-release",
        )
        .unwrap();
        assert_ne!(
            revision,
            f.prepare("cmd", who()).unwrap().review["revision"]
        );
    }
    #[test]
    fn automation_admin_console_nested_readonly_and_effect_time_revocation_refuse_launch() {
        let f = Fixture::new();
        let rows =
            json!([{"path":f.root(),"level":"trusted"},{"path":f.cwd(),"level":"read-only"}]);
        assert!(prepare_at(
            "cmd",
            &f.cwd(),
            &f.root(),
            &f.0.join("System32"),
            who(),
            |path, _| {
                if crate::automation_teleport::execution_trusted(path, &rows) {
                    Ok(())
                } else {
                    Err("synthetic denied full trust".into())
                }
            }
        )
        .is_err());
        let p = f.prepare("cmd", who()).unwrap();
        let called = std::cell::Cell::new(false);
        assert!(checked_request(
            &p,
            &input(&p),
            &p.review,
            || Err("revoked".into()),
            |_| {
                called.set(true);
                Ok(RequestOutcome::Requested)
            }
        )
        .is_err());
        let mut stale = input(&p);
        stale["expectedRevision"] = json!("0".repeat(64));
        assert!(checked_request(
            &p,
            &stale,
            &p.review,
            || Ok(()),
            |_| {
                called.set(true);
                Ok(RequestOutcome::Requested)
            }
        )
        .is_err());
        assert!(!called.get());
    }
    #[test]
    fn automation_admin_console_results_never_claim_verified_elevation_or_control() {
        let f = Fixture::new();
        let p = f.prepare("cmd", who()).unwrap();
        for (error, expected, accepted) in [
            (None, "requested", json!(true)),
            (Some(1223), "cancelled", json!(false)),
            (Some(5), "unconfirmed", Value::Null),
        ] {
            let result = checked_request(
                &p,
                &input(&p),
                &p.review,
                || Ok(()),
                |_| Ok(os_outcome(error)),
            )
            .unwrap();
            assert_eq!(result["outcome"], expected);
            assert_eq!(result["requestAccepted"], accepted);
            for key in [
                "elevationVerified",
                "workingDirectoryVerified",
                "completionVerified",
                "automationAttached",
            ] {
                assert_eq!(result[key], false);
            }
            for key in ["processId", "sessionId", "handle", "password", "token"] {
                assert!(result.get(key).is_none());
            }
        }
    }
}
