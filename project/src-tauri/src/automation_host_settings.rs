use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    fs::{File, OpenOptions},
    io::Read,
    path::{Path, PathBuf},
    time::{Duration, Instant},
};

const SETTINGS_FAMILY: &str = "windows.immersivecontrolpanel_cw5n1h2txyewy";
const GRAPHICS_URI: &str = "ms-settings:display-advancedgraphics";
const MAX_EXE: u64 = 128 * 1024 * 1024;
const MAX_MANIFEST: u64 = 512 * 1024;

fn hash(bytes: impl AsRef<[u8]>) -> String {
    Sha256::digest(bytes.as_ref())
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}
fn revision(review: &Value) -> String {
    hash(review.to_string())
}
fn exact(input: &Value, keys: &[&str]) -> Result<(), String> {
    if input
        .as_object()
        .is_none_or(|o| o.len() != keys.len() || o.keys().any(|k| !keys.contains(&k.as_str())))
    {
        return Err("Host settings accepts only its fixed page and exact review revision".into());
    }
    Ok(())
}
fn page(input: &Value) -> Result<&str, String> {
    match input["page"].as_str() {
        Some(p @ ("windows-features" | "graphics")) => Ok(p),
        _ => Err("Choose the fixed windows-features or graphics page".into()),
    }
}
fn validate(name: &str, input: &Value) -> Result<(), String> {
    match name {
        "android_gpu_adapters" | "android_emulator_graphics_path" => exact(input, &[]),
        "android_host_settings_plan" => {
            exact(input, &["page"])?;
            page(input).map(|_| ())
        }
        "android_host_settings_open" => {
            exact(input, &["page", "expectedRevision"])?;
            page(input)?;
            let value = input["expectedRevision"].as_str().unwrap_or_default();
            if value.len() != 64 || !value.bytes().all(|b| b.is_ascii_hexdigit()) {
                return Err("A complete host-settings plan revision is required".into());
            }
            Ok(())
        }
        _ => Err("Unsupported host-settings operation".into()),
    }
}
pub fn handles(name: &str) -> bool {
    matches!(
        name,
        "android_gpu_adapters"
            | "android_emulator_graphics_path"
            | "android_host_settings_plan"
            | "android_host_settings_open"
    )
}

struct Held {
    review: Value,
    _file: File,
    _parents: Vec<File>,
}
fn hold(path: &Path, max: u64, executable: bool) -> Result<Held, String> {
    use std::os::windows::{fs::OpenOptionsExt, io::AsRawHandle};
    use windows::Win32::{
        Foundation::HANDLE,
        Storage::FileSystem::{GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION},
    };
    if !path.is_absolute() || path.to_string_lossy().starts_with(r"\\") {
        return Err("Host settings requires an ordinary local OS installation".into());
    }
    let parents = crate::automation_browser::lock_directory(
        path.parent()
            .ok_or("Missing host-settings executable parent")?,
    )?;
    let mut file = OpenOptions::new()
        .read(true)
        .share_mode(1)
        .custom_flags(0x00200000)
        .open(path)
        .map_err(|_| "The reviewed host-settings file is busy or unavailable")?;
    let metadata = file
        .metadata()
        .map_err(|_| "Cannot inspect host-settings file")?;
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    unsafe { GetFileInformationByHandle(HANDLE(file.as_raw_handle()), &mut info) }
        .map_err(|_| "Cannot identify host-settings file")?;
    if !metadata.is_file()
        || info.dwFileAttributes & 0x400 != 0
        || metadata.len() == 0
        || metadata.len() > max
    {
        return Err("Host-settings files must be ordinary bounded files without links".into());
    }
    let mut digest = Sha256::new();
    let mut buffer = [0u8; 65536];
    let mut read = 0u64;
    let start = Instant::now();
    loop {
        if start.elapsed() > Duration::from_secs(10) {
            return Err("Host-settings file verification exceeded ten seconds".into());
        }
        let n = file
            .read(&mut buffer)
            .map_err(|_| "Cannot read held host-settings file")?;
        if n == 0 {
            break;
        }
        if read == 0 && executable && !buffer[..n].starts_with(b"MZ") {
            return Err("The fixed host-settings application is not a Windows executable".into());
        }
        read += n as u64;
        if read > max {
            return Err("Host-settings file exceeds its size bound".into());
        }
        digest.update(&buffer[..n]);
    }
    if read != metadata.len() {
        return Err("Host-settings file changed during review".into());
    }
    let sha256: String = digest
        .finalize()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    Ok(Held {
        review: json!({"path":path,"bytes":read,"sha256":sha256,
            "identity":[info.dwVolumeSerialNumber,info.nFileIndexHigh,info.nFileIndexLow]}),
        _file: file,
        _parents: parents,
    })
}
fn same_path(left: &Path, right: &Path) -> bool {
    left.to_string_lossy()
        .replace('/', "\\")
        .eq_ignore_ascii_case(&right.to_string_lossy().replace('/', "\\"))
}
#[derive(Clone, Debug, PartialEq, Eq)]
struct Package {
    full_name: String,
    path: PathBuf,
}
fn validate_package(package: &Package, windows: &Path) -> Result<(), String> {
    let parts: Vec<_> = package.full_name.split('_').collect();
    if parts.len() != 5
        || parts[0] != "windows.immersivecontrolpanel"
        || parts[4] != "cw5n1h2txyewy"
        || package.full_name.len() > 256
        || !parts[1].bytes().all(|b| b.is_ascii_digit() || b == b'.')
        || parts[1].is_empty()
        || !matches!(parts[2], "neutral" | "x64" | "x86" | "arm" | "arm64")
        || parts[3]
            .chars()
            .any(|c| !c.is_ascii_alphanumeric() && c != '-')
        || !same_path(&package.path, &windows.join("ImmersiveControlPanel"))
    {
        return Err("The exact Windows Settings package is not registered at the OS Settings location; no protocol-handler fallback is allowed".into());
    }
    Ok(())
}
fn os_directories() -> Result<(PathBuf, PathBuf), String> {
    use std::os::windows::ffi::OsStringExt;
    use windows::Win32::System::SystemInformation::{GetSystemDirectoryW, GetWindowsDirectoryW};
    let mut os = [0u16; 32768];
    let mut system = [0u16; 32768];
    let a = unsafe { GetWindowsDirectoryW(Some(&mut os)) } as usize;
    let b = unsafe { GetSystemDirectoryW(Some(&mut system)) } as usize;
    if a == 0 || a >= os.len() || b == 0 || b >= system.len() {
        return Err("Windows could not identify its fixed system directories".into());
    }
    Ok((
        PathBuf::from(std::ffi::OsString::from_wide(&os[..a])),
        PathBuf::from(std::ffi::OsString::from_wide(&system[..b])),
    ))
}
fn settings_package() -> Result<Package, String> {
    use windows::{
        core::{HSTRING, PWSTR},
        Win32::Storage::Packaging::Appx::{GetPackagePathByFullName, GetPackagesByPackageFamily},
    };
    let family = HSTRING::from(SETTINGS_FAMILY);
    let mut count = 0u32;
    let mut size = 0u32;
    let first = unsafe { GetPackagesByPackageFamily(&family, &mut count, None, &mut size, None) };
    if first.0 != 234 || count != 1 || size == 0 || size > 32768 {
        return Err("Exactly one installed Windows Settings package is required".into());
    }
    let mut names = [PWSTR::null(); 1];
    let mut buffer = vec![0u16; size as usize];
    let result = unsafe {
        GetPackagesByPackageFamily(
            &family,
            &mut count,
            Some(names.as_mut_ptr()),
            &mut size,
            Some(PWSTR(buffer.as_mut_ptr())),
        )
    };
    if result.0 != 0 || count != 1 {
        return Err("Windows Settings registration changed during inspection".into());
    }
    let address = names[0].0 as usize;
    let base = buffer.as_ptr() as usize;
    let offset = address
        .checked_sub(base)
        .filter(|n| n % 2 == 0)
        .map(|n| n / 2)
        .filter(|n| *n < buffer.len())
        .ok_or("Windows returned an invalid Settings package name")?;
    let tail = &buffer[offset..];
    let end = tail
        .iter()
        .position(|v| *v == 0)
        .ok_or("Unterminated Settings package name")?;
    let full_name =
        String::from_utf16(&tail[..end]).map_err(|_| "Invalid Settings package name")?;
    let full = HSTRING::from(&full_name);
    let mut length = 0u32;
    if unsafe { GetPackagePathByFullName(&full, &mut length, None) }.0 != 234
        || length == 0
        || length > 32768
    {
        return Err("Windows Settings package path is unavailable".into());
    }
    let mut path = vec![0u16; length as usize];
    if unsafe { GetPackagePathByFullName(&full, &mut length, Some(PWSTR(path.as_mut_ptr()))) }.0
        != 0
    {
        return Err("Windows Settings package path changed during inspection".into());
    }
    let end = path
        .iter()
        .position(|v| *v == 0)
        .ok_or("Unterminated Settings package path")?;
    let path = PathBuf::from(
        String::from_utf16(&path[..end]).map_err(|_| "Invalid Settings package path")?,
    );
    Ok(Package { full_name, path })
}
struct Prepared {
    page: String,
    review: Value,
    executable: PathBuf,
    system: PathBuf,
    windows: PathBuf,
    package: Option<Package>,
    _files: Vec<Held>,
}
fn prepare_at(
    page: &str,
    windows: &Path,
    system: &Path,
    package: Option<Package>,
    renderer: Option<Value>,
) -> Result<Prepared, String> {
    let (executable, files, package) = match page {
        "windows-features" => {
            let exe = system.join("OptionalFeatures.exe");
            let held = hold(&exe, MAX_EXE, true)?;
            (exe, vec![held], None)
        }
        "graphics" => {
            let package = package.ok_or("Missing exact Windows Settings package")?;
            validate_package(&package, windows)?;
            if renderer
                .as_ref()
                .and_then(|v| v["rendererPath"].as_str())
                .is_none()
            {
                return Err("The selected Android SDK has no headless emulator renderer; install Android Emulator first".into());
            }
            let exe = package.path.join("SystemSettings.exe");
            let held = hold(&exe, MAX_EXE, true)?;
            let manifest = hold(&package.path.join("AppxManifest.xml"), MAX_MANIFEST, false)?;
            (exe, vec![held, manifest], Some(package))
        }
        _ => return Err("Unsupported fixed host-settings page".into()),
    };
    let review = json!({"page":page,"scope":"current Windows user; host-wide settings UI",
        "files":files.iter().map(|f| &f.review).collect::<Vec<_>>(),
        "package":package.as_ref().map(|p| json!({"family":SETTINGS_FAMILY,"fullName":p.full_name,"path":p.path})),
        "uri":if page=="graphics" {Some(GRAPHICS_URI)} else {None},
        "arguments":[], "renderer":renderer,
        "activation":if page=="graphics" {"WinRT exact TargetApplicationPackageFamilyName; no default protocol association"} else {"fixed GetSystemDirectoryW OptionalFeatures.exe; no arguments or elevation"},
        "effect":"Request opening only. No GPU is selected, Windows feature enabled/disabled, driver installed or restart performed. Manual choice and any Windows permission prompts remain required.",
        "authority":"Existing Windows system application and package-registration authority. OS servicing or package changes require fresh review; this does not lock the Windows service/package registration database."});
    Ok(Prepared {
        page: page.into(),
        review,
        executable,
        system: system.into(),
        windows: windows.into(),
        package,
        _files: files,
    })
}
fn prepare(page: &str) -> Result<Prepared, String> {
    let (windows, system) = os_directories()?;
    let (package, renderer) = if page == "graphics" {
        (
            Some(settings_package()?),
            Some(crate::androidsdk::emulator_graphics_settings(false)),
        )
    } else {
        (None, None)
    };
    prepare_at(page, &windows, &system, package, renderer)
}
fn checked_open(
    prepared: &Prepared,
    input: &Value,
    review: &Value,
    open: impl FnOnce(&Prepared) -> Result<Value, String>,
) -> Result<Value, String> {
    if &prepared.review != review || input["expectedRevision"] != revision(&prepared.review) {
        return Err("Host-settings runtime, package or selected renderer changed; request a fresh plan and approval".into());
    }
    let status = open(prepared)?;
    Ok(
        json!({"page":prepared.page,"requestAccepted":status["requestAccepted"],
        "opened":status["opened"],"completionVerified":false,"settingsChangesRequested":false,"settingsChanged":null,
        "manualChoiceRequired":true,"status":status,"renderer":prepared.review["renderer"]}),
    )
}
fn launch(prepared: &Prepared) -> Result<Value, String> {
    if prepared.page == "windows-features" {
        use std::os::windows::process::CommandExt;
        let child = std::process::Command::new(&prepared.executable)
            .env_clear()
            .env("SystemRoot", &prepared.windows)
            .env("WINDIR", &prepared.windows)
            .env("PATH", &prepared.system)
            .current_dir(&prepared.system)
            .creation_flags(0x00000008)
            .spawn()
            .map_err(|_| {
                "Windows Features launch was refused; open it manually if elevation is required"
            })?;
        return Ok(
            json!({"requestAccepted":true,"opened":null,"processId":child.id(),"message":"Windows accepted the launch request; page display is not observed"}),
        );
    }
    use windows::{
        core::HSTRING,
        Foundation::Uri,
        System::{Launcher, LauncherOptions},
        Win32::System::WinRT::{RoInitialize, RoUninitialize, RO_INIT_MULTITHREADED},
    };
    struct Apartment;
    impl Drop for Apartment {
        fn drop(&mut self) {
            unsafe {
                RoUninitialize();
            }
        }
    }
    unsafe { RoInitialize(RO_INIT_MULTITHREADED) }
        .map_err(|_| "Cannot initialize Windows Settings activation on this worker")?;
    let _apartment = Apartment;
    if prepared.package.as_ref() != Some(&settings_package()?) {
        return Err("Windows Settings registration changed immediately before opening; request fresh review".into());
    }
    let options = LauncherOptions::new()
        .map_err(|_| "Windows targeted Settings activation is unavailable")?;
    options
        .SetTargetApplicationPackageFamilyName(&HSTRING::from(SETTINGS_FAMILY))
        .map_err(|_| "Windows could not bind the exact Settings package")?;
    let uri = Uri::CreateUri(&HSTRING::from(GRAPHICS_URI))
        .map_err(|_| "Windows rejected its fixed graphics URI")?;
    let operation = Launcher::LaunchUriWithOptionsAsync(&uri, &options)
        .map_err(|_| "Windows refused the targeted graphics-settings request")?;
    let start = Instant::now();
    loop {
        let status = operation
            .Status()
            .map_err(|_| "Windows did not return the graphics-settings activation status")?;
        if status.0 != 0 {
            let opened = operation.GetResults().map_err(|_| {
                "Windows graphics-settings activation failed; no handler fallback was attempted"
            })?;
            return Ok(json!({"requestAccepted":opened,"opened":opened,
                "message":"Windows reported the URI launch result. The selected page and any manual settings changes are not observed."}));
        }
        if start.elapsed() >= Duration::from_secs(10) {
            let _ = operation.Cancel();
            return Ok(
                json!({"requestAccepted":true,"opened":null,"message":"Activation was requested but did not report a result within ten seconds; cancellation was requested. The page may still open. No settings changes were requested."}),
            );
        }
        std::thread::sleep(Duration::from_millis(25));
    }
}
pub fn preflight(name: &str, input: &Value, _root: &str) -> Result<Value, String> {
    validate(name, input)?;
    if matches!(
        name,
        "android_gpu_adapters" | "android_emulator_graphics_path"
    ) {
        return Ok(json!({"operation":name,"effect":"read-only existing Android host metadata"}));
    }
    let prepared = prepare(page(input)?)?;
    if name == "android_host_settings_open"
        && input["expectedRevision"] != revision(&prepared.review)
    {
        return Err("Host-settings plan changed; request fresh review".into());
    }
    Ok(prepared.review)
}
pub fn execute(name: &str, input: &Value, _root: &str, review: &Value) -> Result<Value, String> {
    validate(name, input)?;
    match name {
        "android_gpu_adapters" => Ok(crate::androidsdk::list_emulator_gpu_adapters()),
        "android_emulator_graphics_path" => {
            Ok(crate::androidsdk::emulator_graphics_settings(false))
        }
        "android_host_settings_plan" => {
            let prepared = prepare(page(input)?)?;
            Ok(json!({"revision":revision(&prepared.review),"review":prepared.review}))
        }
        "android_host_settings_open" => {
            checked_open(&prepare(page(input)?)?, input, review, launch)
        }
        _ => Err("Unsupported host-settings operation".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn fixture() -> PathBuf {
        let dir =
            std::env::temp_dir().join(format!("spale-host-settings-{}", crate::core::new_uuid()));
        std::fs::create_dir_all(dir.join("System32")).unwrap();
        std::fs::create_dir(dir.join("ImmersiveControlPanel")).unwrap();
        std::fs::write(
            dir.join("System32/OptionalFeatures.exe"),
            b"MZsynthetic-only-never-executed",
        )
        .unwrap();
        std::fs::write(
            dir.join("ImmersiveControlPanel/SystemSettings.exe"),
            b"MZsynthetic-settings-never-executed",
        )
        .unwrap();
        std::fs::write(
            dir.join("ImmersiveControlPanel/AppxManifest.xml"),
            b"<Package />",
        )
        .unwrap();
        dir
    }
    fn package(dir: &Path) -> Package {
        Package {
            full_name: "windows.immersivecontrolpanel_10.0.1.0_neutral_neutral_cw5n1h2txyewy"
                .into(),
            path: dir.join("ImmersiveControlPanel"),
        }
    }
    #[test]
    fn automation_host_settings_fixed_inputs_reject_programs_features_and_secrets() {
        assert!(validate("android_gpu_adapters", &json!({})).is_ok());
        assert!(validate("android_emulator_graphics_path", &json!({"open":true})).is_err());
        for extra in ["program", "uri", "feature", "enabled", "gpu", "password"] {
            let mut input = json!({"page":"graphics"});
            input[extra] = json!("unaccepted");
            assert!(validate("android_host_settings_plan", &input).is_err());
        }
        assert!(validate(
            "android_host_settings_plan",
            &json!({"page":"ms-settings:other"})
        )
        .is_err());
        assert!(validate(
            "android_host_settings_open",
            &json!({"page":"graphics","expectedRevision":"old"})
        )
        .is_err());
    }
    #[test]
    fn automation_host_settings_package_binding_is_fixed_and_held() {
        let dir = fixture();
        let p = package(&dir);
        let renderer =
            Some(json!({"rendererPath":"synthetic-selected-renderer.exe","opened":false}));
        assert!(prepare_at(
            "graphics",
            &dir,
            &dir.join("System32"),
            Some(p.clone()),
            None
        )
        .is_err());
        let mut wrong = p.clone();
        wrong.path = dir.join("other-package");
        assert!(prepare_at(
            "graphics",
            &dir,
            &dir.join("System32"),
            Some(wrong),
            renderer.clone()
        )
        .is_err());
        let mut wrong = p.clone();
        wrong.full_name = wrong.full_name.replace("cw5n1h2txyewy", "otherpublisher");
        assert!(prepare_at(
            "graphics",
            &dir,
            &dir.join("System32"),
            Some(wrong),
            renderer.clone()
        )
        .is_err());
        let held = prepare_at("graphics", &dir, &dir.join("System32"), Some(p), renderer).unwrap();
        assert_eq!(held.review["package"]["family"], SETTINGS_FAMILY);
        assert_eq!(held.review["uri"], GRAPHICS_URI);
        assert!(std::fs::write(&held.executable, b"replacement").is_err());
        assert!(std::fs::rename(dir.join("ImmersiveControlPanel"), dir.join("moved")).is_err());
        assert!(std::fs::write(
            dir.join("ImmersiveControlPanel/AppxManifest.xml"),
            b"replacement"
        )
        .is_err());
        drop(held);
        std::fs::remove_dir_all(dir).unwrap();
    }
    #[test]
    fn automation_host_settings_open_is_review_bound_and_never_selects() {
        let dir = fixture();
        let prepared =
            prepare_at("windows-features", &dir, &dir.join("System32"), None, None).unwrap();
        let input =
            json!({"page":"windows-features","expectedRevision":revision(&prepared.review)});
        let calls = std::cell::Cell::new(0);
        let fake = |p: &Prepared| {
            calls.set(calls.get() + 1);
            assert_eq!(p.executable, dir.join("System32/OptionalFeatures.exe"));
            Ok(json!({"requestAccepted":true,"opened":null}))
        };
        let result = checked_open(&prepared, &input, &prepared.review, fake).unwrap();
        assert_eq!(calls.get(), 1);
        assert_eq!(result["settingsChangesRequested"], false);
        assert_eq!(result["settingsChanged"], Value::Null);
        assert_eq!(result["manualChoiceRequired"], true);
        assert_eq!(result["completionVerified"], false);
        assert!(checked_open(&prepared, &input, &json!({"stale":true}), fake).is_err());
        let mut stale = input;
        stale["expectedRevision"] = json!("0".repeat(64));
        assert!(checked_open(&prepared, &stale, &prepared.review, fake).is_err());
        assert_eq!(calls.get(), 1);
        drop(prepared);
        std::fs::remove_dir_all(dir).unwrap();
    }
}
