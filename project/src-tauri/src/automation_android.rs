use crate::automation_adb::Target;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    fs::{File, OpenOptions},
    io::{Read, Seek, SeekFrom, Write},
    path::{Path, PathBuf},
};
const MAX_FILE: u64 = 512 * 1024 * 1024;
const MAX_TEXT: u64 = 1024 * 1024;
fn arg<'a>(v: &'a Value, k: &str) -> Result<&'a str, String> {
    v[k].as_str().ok_or_else(|| format!("Missing {k}"))
}
fn transport(v: &Value) -> Result<Target<'_>, String> {
    let id = arg(&v["device"], "transportId")?;
    if id.is_empty()
        || id.len() > 20
        || !id.bytes().all(|c| c.is_ascii_digit())
        || id.parse::<u64>().ok().is_none_or(|n| n == 0)
    {
        return Err(
            "ADB must report a numeric transport ID; update Platform Tools and reconnect".into(),
        );
    }
    Ok(Target {
        id,
        server: &v["device"]["adbServer"],
    })
}
fn adb(
    transport: Target<'_>,
    args: &[String],
    sink: Option<File>,
    limit: u64,
    timeout: u64,
) -> Result<crate::android::AutomationOutput, String> {
    if transport.id.is_empty() || !transport.id.bytes().all(|c| c.is_ascii_digit()) {
        return Err("Invalid exact ADB transport".into());
    }
    crate::android::automation_adb(transport, args, timeout, sink, limit)
}
fn shell(t: Target<'_>, command: String) -> Result<String, String> {
    let out = adb(t, &["shell".into(), command], None, MAX_TEXT, 10000)?;
    String::from_utf8(out.stdout).map_err(|_| "Device returned invalid text".into())
}
fn quote(s: &str) -> String {
    crate::android::remote_argument(s)
}
pub fn device_snapshot_from(rows: &Value, id: &str) -> Result<Value, String> {
    let row = rows
        .as_array()
        .and_then(|rows| rows.iter().find(|r| r["id"] == id))
        .ok_or("Device is no longer connected")?;
    if row["status"] != "online" {
        return Err("Device is not online and authorized by Android".into());
    }
    let binding = json!({"id":row["id"],"name":row["name"],"model":row["model"],"type":row["type"],"connectionType":row["connectionType"],"transportId":row["transportId"],"avdName":row["avdName"],"adbServer":row["adbServer"]});
    transport(&json!({"device":binding}))?;
    let revision = Sha256::digest(binding.to_string().as_bytes())
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect::<String>();
    Ok(json!({"device":binding,"revision":revision}))
}
pub fn device_snapshot(id: &str) -> Result<Value, String> {
    let _work = crate::automation_android_disconnect::admit_work()?;
    if !crate::android::valid_device_id(id) || id.starts_with('-') {
        return Err("Invalid exact device identity".into());
    }
    let rows = crate::automation_adb::devices()?;
    let mut row = rows
        .as_array()
        .and_then(|rows| rows.iter().find(|row| row["id"] == id))
        .cloned()
        .ok_or("Device is no longer connected")?;
    let is_emulator = id.starts_with("emulator-");
    let preliminary = device_snapshot_from(&json!([row]), id)?;
    if is_emulator {
        let out = adb(
            transport(&preliminary)?,
            &["emu".into(), "avd".into(), "name".into()],
            None,
            65536,
            5000,
        )?;
        let name = String::from_utf8_lossy(&out.stdout)
            .lines()
            .find(|l| !l.trim().is_empty() && *l != "OK")
            .map(|l| l.trim().to_string());
        row["avdName"] = json!(name);
    }
    device_snapshot_from(&json!([row]), id)
}
pub fn remote_path(path: &str, write: bool) -> Result<(), String> {
    if !crate::android::safe_remote_path(path)
        || path.contains("//")
        || (path.len() > 1 && path.ends_with('/'))
        || path.chars().any(char::is_control)
        || path.split('/').any(|s| s == ".")
    {
        return Err(
            "Use a canonical absolute device path without repeated or trailing slashes".into(),
        );
    }
    let normalized = path.trim_end_matches('/');
    if write
        && (crate::android::forbidden_write(path)
            || [
                "",
                "/sdcard",
                "/storage",
                "/storage/emulated",
                "/storage/emulated/0",
                "/data",
                "/data/local",
                "/data/local/tmp",
            ]
            .contains(&normalized))
    {
        return Err("Device system/storage roots cannot be modified by automation".into());
    }
    Ok(())
}
pub fn file_fingerprint(path: &str) -> Result<Value, String> {
    use std::io::Read;
    let meta = std::fs::symlink_metadata(path).map_err(|_| "File is unavailable")?;
    if !meta.is_file() || meta.file_type().is_symlink() || meta.len() > 512 * 1024 * 1024 {
        return Err("Choose a regular file of at most 512 MiB".into());
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if meta.file_attributes() & 0x400 != 0 {
            return Err("Linked files require manual handling".into());
        }
    }
    let mut file = std::fs::File::open(path).map_err(|_| "File cannot be read")?;
    let mut hash = Sha256::new();
    let mut buffer = [0u8; 65536];
    let mut size = 0u64;
    loop {
        let count = file.read(&mut buffer).map_err(|_| "File cannot be read")?;
        if count == 0 {
            break;
        }
        size += count as u64;
        if size > 512 * 1024 * 1024 {
            return Err("File grew beyond the review limit".into());
        }
        hash.update(&buffer[..count]);
    }
    Ok(
        json!({"path":path,"bytes":size,"sha256":hash.finalize().iter().map(|b|format!("{b:02x}")).collect::<String>()}),
    )
}
fn check_pull_row(row: &Value, size: &Value) -> Result<(), String> {
    if !row["permissions"]
        .as_str()
        .is_some_and(|p| p.starts_with('-'))
        || row["isDirectory"] == true
        || row["isSymlink"] == true
        || row["size"].as_u64().is_none_or(|n| n > 512 * 1024 * 1024)
        || &row["size"] != size
    {
        return Err("Pull requires one unchanged regular file of at most 512 MiB; inspect android_files_list".into());
    }
    Ok(())
}

fn transfer_path(path: &str) -> Result<(), String> {
    let parts: Vec<_> = path.split('/').collect();
    let shared = path.starts_with("/data/local/tmp/")
        || path.starts_with("/sdcard/")
        || (parts.get(1) == Some(&"storage")
            && ((parts.get(2) == Some(&"emulated")
                && parts
                    .get(3)
                    .is_some_and(|s| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit()))
                && parts.len() > 4)
                || (parts
                    .get(2)
                    .is_some_and(|s| *s != "emulated" && !s.is_empty())
                    && parts.len() > 3)));
    if !shared {
        return Err("Device transfers and writes require a child of shared storage or /data/local/tmp; system and app-private paths require the Android UI".into());
    }
    Ok(())
}
fn resolve_remote(
    t: Target<'_>,
    path: &str,
    write: bool,
    new_leaf: bool,
) -> Result<String, String> {
    remote_path(path, write)?;
    if crate::automation::protected(path) {
        return Err("Protected device path".into());
    }
    let (inspect, leaf) = if new_leaf {
        let (parent, leaf) = path.rsplit_once('/').ok_or("Invalid device path")?;
        (if parent.is_empty() { "/" } else { parent }, Some(leaf))
    } else {
        (path, None)
    };
    let result = shell(t, format!("readlink -f -- {}", quote(inspect)))?;
    let resolved = result.trim_end_matches(['\r', '\n']);
    if resolved.is_empty() || resolved.contains(['\n', '\r']) {
        return Err("Device cannot resolve this path exactly; use Android UI".into());
    }
    let resolved = if let Some(leaf) = leaf {
        format!("{}/{leaf}", resolved.trim_end_matches('/'))
    } else {
        resolved.to_string()
    };
    remote_path(&resolved, write)?;
    if crate::automation::protected(&resolved) {
        return Err("Resolved device path is protected".into());
    }
    if write {
        transfer_path(&resolved)?;
    }
    Ok(resolved)
}
fn remote_entry(t: Target<'_>, path: &str) -> Result<Value, String> {
    let text = shell(t, format!("ls -ld --color=never -- {}", quote(path)))?;
    let mut row = text
        .lines()
        .find_map(|line| crate::android::parse_ls_line(line, "/"))
        .ok_or("Device file metadata unavailable")?;
    row["path"] = json!(path);
    Ok(row)
}
fn check_source_row(row: &Value) -> Result<(), String> {
    if row["isSymlink"] == true
        || !row["permissions"]
            .as_str()
            .is_some_and(|p| p.starts_with('-') || p.starts_with('d'))
    {
        return Err("Device links and special files require the Android UI; their targets are never substituted".into());
    }
    Ok(())
}
fn remote_source(t: Target<'_>, path: &str, write: bool) -> Result<(String, Value), String> {
    let resolved = resolve_remote(t, path, write, true)?;
    let row = remote_entry(t, &resolved)?;
    check_source_row(&row)?;
    Ok((resolved, row))
}
fn checked_file(path: &Path, root: &str, limit: u64) -> Result<(), String> {
    crate::automation::check_path(&path.to_string_lossy(), root)?;
    if !path.exists() {
        return Ok(());
    }
    let meta =
        std::fs::symlink_metadata(path).map_err(|_| "Cannot inspect Android project input")?;
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if meta.file_attributes() & 0x400 != 0 {
            return Err("Linked Android project inputs require manual handling".into());
        }
    }
    if meta.file_type().is_symlink() || !meta.is_file() || meta.len() > limit {
        return Err("Android project input must be a bounded regular file".into());
    }
    Ok(())
}
fn checked_tree(path: &Path, root: &str) -> Result<(), String> {
    crate::automation::check_path(&path.to_string_lossy(), root)?;
    if path.exists() {
        crate::automation::check_tree(&path.to_string_lossy(), root)?;
    }
    Ok(())
}
fn project_preflight(name: &str, input: &Value, root: &str) -> Result<Value, String> {
    let path = arg(input, "path")?;
    crate::automation::check_path(path, root)?;
    let dir = Path::new(path);
    match name {
        "android_layout_xml" => checked_file(dir, root, 2 * MAX_TEXT)?,
        "android_outputs" => checked_tree(&dir.join("app/build/outputs"), root)?,
        "android_layouts" => checked_tree(&dir.join("app/src/main/res/layout"), root)?,
        "android_variants" => {
            let module = arg(input, "module")?;
            if module.is_empty()
                || module.split('/').any(|s| {
                    s.is_empty()
                        || !s
                            .bytes()
                            .all(|b| b.is_ascii_alphanumeric() || b"_-".contains(&b))
                })
            {
                return Err("Choose a relative Android module name".into());
            }
            let module_dir = dir.join(module);
            crate::automation::check_path(&module_dir.to_string_lossy(), root)?;
            for file in ["build.gradle", "build.gradle.kts"] {
                checked_file(&module_dir.join(file), root, MAX_TEXT)?;
            }
        }
        "android_project" | "android_modules" => {
            for file in [
                "settings.gradle",
                "settings.gradle.kts",
                "build.gradle",
                "build.gradle.kts",
                "gradlew.bat",
            ] {
                checked_file(&dir.join(file), root, MAX_TEXT)?;
            }
            if name == "android_project" {
                for file in [
                    "app/build.gradle",
                    "app/build.gradle.kts",
                    "app/src/main/AndroidManifest.xml",
                ] {
                    checked_file(&dir.join(file), root, MAX_TEXT)?;
                }
                for sub in [
                    "app/src/main/java",
                    "app/src/main/kotlin",
                    "app/src/main/res/layout",
                ] {
                    checked_tree(&dir.join(sub), root)?;
                }
            }
            if name == "android_modules" {
                for file in ["settings.gradle.kts", "settings.gradle"] {
                    let file = dir.join(file);
                    if let Ok(text) = std::fs::read_to_string(file) {
                        for line in text.lines().filter(|l| l.trim().starts_with("include")) {
                            for delim in ['\"', '\''] {
                                for raw in line.split(delim).skip(1).step_by(2) {
                                    let module = raw.trim_start_matches(':').replace(':', "/");
                                    if module.is_empty() {
                                        continue;
                                    }
                                    let module_dir = dir.join(module);
                                    crate::automation::check_path(
                                        &module_dir.to_string_lossy(),
                                        root,
                                    )?;
                                    for name in ["build.gradle", "build.gradle.kts"] {
                                        checked_file(&module_dir.join(name), root, MAX_TEXT)?;
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
        _ => return Err("Unsupported Android project read".into()),
    }
    Ok(json!({"path":path}))
}
pub fn handles(name: &str) -> bool {
    matches!(
        name,
        "android_devices"
            | "android_device_snapshot"
            | "android_screen_size"
            | "android_files_list"
            | "android_storage"
            | "android_tap"
            | "android_swipe"
            | "android_key"
            | "android_text"
            | "android_folder_create"
            | "android_files_move"
            | "android_files_delete"
            | "android_files_push"
            | "android_files_pull"
            | "android_install_apk"
            | "android_uninstall_app"
            | "android_launch_app"
            | "android_project"
            | "android_modules"
            | "android_variants"
            | "android_outputs"
            | "android_layouts"
            | "android_layout_xml"
    )
}
pub fn preflight(name: &str, input: &Value, root: &str) -> Result<Value, String> {
    let _work = if input["device"].is_string() {
        Some(crate::automation_android_disconnect::admit_work()?)
    } else {
        None
    };
    if !handles(name) {
        return Err("Unsupported native Android operation".into());
    }
    if name == "android_devices" {
        crate::automation::check_path(root, root)?;
        return Ok(json!({"existingLocalAdbServerOnly":true}));
    }
    if !input["device"].is_string() {
        return project_preflight(name, input, root);
    }
    let snapshot = device_snapshot(arg(input, "device")?)?;
    let t = transport(&snapshot)?;
    if input["expectedDeviceRevision"].is_string()
        && input["expectedDeviceRevision"] != snapshot["revision"]
    {
        return Err("Android transport changed; inspect android_device_snapshot again".into());
    }
    let mut review = json!({"snapshot":snapshot});
    match name {
        "android_folder_create" | "android_files_push" => {
            let path = resolve_remote(t, arg(input, "remote")?, true, true)?;
            if shell(
                t,
                format!("test ! -e {} && test ! -L {}", quote(&path), quote(&path)),
            )
            .is_err()
            {
                return Err(
                    "Choose a new remote destination; automation never replaces device files"
                        .into(),
                );
            }
            review["remote"] = json!(path);
        }
        "android_files_move" => {
            let (from, source) = remote_source(t, arg(input, "from")?, true)?;
            review["source"] = source;
            review["from"] = json!(from);
            let to = resolve_remote(t, arg(input, "to")?, true, true)?;
            if shell(
                t,
                format!("test ! -e {} && test ! -L {}", quote(&to), quote(&to)),
            )
            .is_err()
            {
                return Err("Move destination already exists".into());
            }
            review["to"] = json!(to);
        }
        "android_files_delete" => {
            let (path, source) = remote_source(t, arg(input, "remote")?, true)?;
            review["source"] = source;
            review["remote"] = json!(path);
        }
        "android_files_pull" => {
            let (remote, source) = remote_source(t, arg(input, "remote")?, false)?;
            transfer_path(&remote)?;
            check_pull_row(&source, &input["expectedSize"])?;
            review["source"] = source;
            review["remote"] = json!(remote);
            crate::automation::check_path(arg(input, "path")?, root)?;
            if Path::new(arg(input, "path")?).exists() {
                return Err("Choose a new destination file".into());
            }
        }
        "android_files_list" | "android_storage" => {
            review["remote"] = json!(resolve_remote(t, arg(input, "remote")?, false, false)?)
        }
        _ => (),
    }
    if matches!(name, "android_files_push" | "android_install_apk") {
        let path = arg(input, "path")?;
        crate::automation::check_path(path, root)?;
        let fingerprint = file_fingerprint(path)?;
        if fingerprint["sha256"] != input["expectedSha256"] {
            return Err("Local file changed; inspect file_fingerprint again".into());
        }
        review["file"] = fingerprint;
    }
    Ok(review)
}
struct Stage {
    directory: PathBuf,
    path: PathBuf,
    guards: Vec<File>,
}
impl Stage {
    fn new(extension: &str) -> Result<Self, String> {
        let directory = crate::core::user_data_path()
            .join(".spalecontest")
            .join("automation-transfer")
            .join(crate::core::new_uuid());
        std::fs::create_dir_all(&directory).map_err(|_| "Transfer staging unavailable")?;
        let path = directory.join(format!("payload.{extension}"));
        let guards = crate::automation_browser::lock_directory(&directory)?;
        Ok(Self {
            directory,
            path,
            guards,
        })
    }
    fn create(&self) -> Result<File, String> {
        use std::os::windows::fs::OpenOptionsExt;
        OpenOptions::new()
            .read(true)
            .write(true)
            .create_new(true)
            .share_mode(1)
            .open(&self.path)
            .map_err(|_| "Transfer staging unavailable".into())
    }
}
impl Drop for Stage {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.path);
        self.guards.clear();
        let _ = std::fs::remove_dir(&self.directory);
    }
}
fn copy_bounded(
    mut from: impl Read,
    mut to: impl Write,
    limit: u64,
) -> Result<(u64, String), String> {
    let mut hash = Sha256::new();
    let mut size = 0u64;
    let mut buf = [0u8; 65536];
    loop {
        let n = from.read(&mut buf).map_err(|_| "Transfer read failed")?;
        if n == 0 {
            break;
        }
        size += n as u64;
        if size > limit {
            return Err("Transfer exceeds the approved size limit".into());
        }
        hash.update(&buf[..n]);
        to.write_all(&buf[..n])
            .map_err(|_| "Transfer write failed")?;
    }
    Ok((
        size,
        hash.finalize().iter().map(|b| format!("{b:02x}")).collect(),
    ))
}
fn stage_source(source: &str, expected: &str, stage: &Stage) -> Result<File, String> {
    let _source_parents = crate::automation_browser::lock_directory(
        Path::new(source)
            .parent()
            .ok_or("Missing upload source parent")?,
    )?;
    let mut output = stage.create()?;
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.custom_flags(0x00200000).share_mode(1);
    }
    let input = options
        .open(source)
        .map_err(|_| "Source file unavailable")?;
    let metadata = input
        .metadata()
        .map_err(|_| "Source metadata unavailable")?;
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if metadata.file_attributes() & 0x400 != 0 {
            return Err("Linked source files require manual handling".into());
        }
    }
    if !metadata.is_file() || metadata.len() > MAX_FILE {
        return Err("Source must be a bounded regular file".into());
    }
    let (_, hash) = copy_bounded(input, &mut output, MAX_FILE)?;
    if hash != expected {
        return Err("Source changed during review; no device action was taken".into());
    }
    output
        .sync_all()
        .map_err(|_| "Transfer staging flush failed")?;
    output
        .seek(SeekFrom::Start(0))
        .map_err(|_| "Cannot rewind held upload")?;
    Ok(output)
}
fn publish_new(mut input: File, destination: &Path, size: u64) -> Result<(), String> {
    let _parents = crate::automation_browser::lock_directory(
        destination
            .parent()
            .ok_or("Download destination parent is unavailable")?,
    )?;
    input
        .seek(SeekFrom::Start(0))
        .map_err(|_| "Held staged transfer unavailable")?;
    if input
        .metadata()
        .map_err(|_| "Staged transfer unavailable")?
        .len()
        != size
    {
        return Err("Device file changed size during transfer".into());
    }
    let mut output = crate::automation_browser::create_new_file(destination)
        .map_err(|_| "Destination now exists or cannot be created; nothing was overwritten")?;
    let result = copy_bounded(input, &mut output, size).and_then(|(n, _)| {
        if n == size {
            output
                .sync_all()
                .map_err(|_| "Download flush failed".into())
        } else {
            Err("Transfer size changed".into())
        }
    });
    result.map_err(|e| format!("{e}; inspect the partial new destination before retrying"))
}
pub fn execute(name: &str, input: &Value, root: &str, review: &Value) -> Result<Value, String> {
    if name == "android_devices" {
        crate::automation::check_path(root, root)?;
        let _work = crate::automation_android_disconnect::admit_work()?;
        return crate::automation_adb::devices();
    }
    let _work = if input["device"].is_string() {
        Some(crate::automation_android_disconnect::admit_work()?)
    } else {
        None
    };
    if !input["device"].is_string() {
        project_preflight(name, input, root)?;
        let path = arg(input, "path")?;
        return Ok(match name {
            "android_project" => crate::androidproj::detect_project(path),
            "android_modules" => crate::androidproj::detect_modules(path),
            "android_variants" => crate::androidproj::detect_variants(path, arg(input, "module")?),
            "android_outputs" => crate::androidproj::list_build_outputs(path),
            "android_layouts" => crate::androidproj::list_layout_files(path),
            "android_layout_xml" => crate::androidproj::read_layout_xml(path),
            _ => return Err("Unsupported Android read".into()),
        });
    }
    let t = transport(&review["snapshot"])?;
    if name == "android_device_snapshot" {
        return Ok(review["snapshot"].clone());
    }
    let remote = || arg(review, "remote");
    match name {
        "android_screen_size" => Ok(crate::android::screen_size_from_output(&shell(
            t,
            "wm size".into(),
        )?)),
        "android_files_list" => {
            let path = remote()?;
            let text = shell(t, format!("ls -la --color=never -- {}", quote(path)))?;
            let entries: Vec<_> = text
                .lines()
                .filter_map(|line| crate::android::parse_ls_line(line, path))
                .filter(|r| !crate::automation::protected(r["path"].as_str().unwrap_or("")))
                .take(5000)
                .collect();
            Ok(json!({"ok":true,"entries":entries}))
        }
        "android_storage" => {
            let path = remote()?;
            let text = shell(t, format!("df -k -- {}", quote(path)))?;
            let row=text.lines().skip(1).find_map(|line|{let fields:Vec<_>=line.split_whitespace().collect();Some(json!({"totalBytes":fields.get(1)?.parse::<u64>().ok()?.checked_mul(1024)?,"usedBytes":fields.get(2)?.parse::<u64>().ok()?.checked_mul(1024)?,"freeBytes":fields.get(3)?.parse::<u64>().ok()?.checked_mul(1024)?,"mountPoint":path}))}).ok_or("Device storage metadata unavailable")?;
            Ok(row)
        }
        "android_files_pull" => {
            let path = remote()?;
            check_pull_row(&remote_entry(t, path)?, &input["expectedSize"])?;
            let stage = Stage::new("download")?;
            let file = stage.create()?;
            let output = file
                .try_clone()
                .map_err(|_| "Cannot retain exact download staging file")?;
            let size = input["expectedSize"]
                .as_u64()
                .ok_or("Missing expected size")?;
            adb(
                t,
                &[
                    "exec-out".into(),
                    format!(
                        "test -f {p} && test ! -L {p} && cat -- {p}",
                        p = quote(path)
                    ),
                ],
                Some(output),
                size,
                300000,
            )?;
            let destination = Path::new(arg(input, "path")?);
            let _parents = crate::automation_browser::lock_directory(
                destination
                    .parent()
                    .ok_or("Download destination parent is unavailable")?,
            )?;
            crate::automation::check_path(arg(input, "path")?, root)?;
            publish_new(file, destination, size)?;
            Ok(json!({"ok":true,"bytes":size}))
        }
        "android_files_push" | "android_install_apk" => {
            let source = arg(input, "path")?;
            crate::automation::check_path(source, root)?;
            let stage = Stage::new(if name == "android_install_apk" {
                "apk"
            } else {
                "upload"
            })?;
            let staged = stage_source(source, arg(input, "expectedSha256")?, &stage)?;
            let out = if name == "android_install_apk" {
                let size = staged
                    .metadata()
                    .map_err(|_| "Held APK size unavailable")?
                    .len();
                crate::android::automation_adb_with_input(
                    t,
                    &[
                        "shell".into(),
                        "-T".into(),
                        format!("cmd package install -r -S {size}"),
                    ],
                    300000,
                    None,
                    MAX_TEXT,
                    Some(staged),
                )?
            } else {
                let dest = remote()?;
                shell(
                    t,
                    format!("test ! -e {p} && test ! -L {p}", p = quote(dest)),
                )?;
                let args = vec![
                    "shell".into(),
                    "-T".into(),
                    format!("set -C; cat > {}", quote(dest)),
                ];
                crate::android::automation_adb_with_input(
                    t,
                    &args,
                    300000,
                    None,
                    MAX_TEXT,
                    Some(staged),
                )?
            };
            if name == "android_install_apk"
                && !String::from_utf8_lossy(&out.stdout).contains("Success")
            {
                return Err(format!(
                    "APK install refused: {} {}",
                    String::from_utf8_lossy(&out.stdout),
                    out.stderr
                ));
            }
            Ok(json!({"ok":true}))
        }
        _ => {
            let command = match name {
                "android_tap" => format!("input tap {} {}", input["x"], input["y"]),
                "android_swipe" => format!(
                    "input swipe {} {} {} {} {}",
                    input["x1"], input["y1"], input["x2"], input["y2"], input["durationMs"]
                ),
                "android_key" => format!("input keyevent {}", input["keyCode"]),
                "android_text" => format!("input text {}", quote(arg(input, "text")?)),
                "android_folder_create" => format!("mkdir -- {}", quote(remote()?)),
                "android_files_delete" => format!(
                    "rm {} -- {}",
                    if input["recursive"] == true {
                        "-rf"
                    } else {
                        "-f"
                    },
                    quote(remote()?)
                ),
                "android_files_move" => {
                    let from = quote(arg(review, "from")?);
                    let to = quote(arg(review, "to")?);
                    format!("test ! -e {to} && test ! -L {to} && mv -n -T -- {from} {to} && test ! -e {from} && test ! -L {from}")
                }
                "android_launch_app" => format!(
                    "monkey -p {} -c android.intent.category.LAUNCHER 1",
                    quote(arg(input, "package")?)
                ),
                "android_uninstall_app" => {
                    let out = adb(
                        t,
                        &["uninstall".into(), arg(input, "package")?.into()],
                        None,
                        MAX_TEXT,
                        60000,
                    )?;
                    if !String::from_utf8_lossy(&out.stdout).contains("Success") {
                        return Err("Android did not report uninstall success".into());
                    }
                    return Ok(json!({"ok":true}));
                }
                _ => return Err("Unsupported native Android operation".into()),
            };
            let output = shell(t, command)?;
            if name == "android_launch_app"
                && (output.to_lowercase().contains("error")
                    || !output.contains("Events injected: 1"))
            {
                return Err("Android did not confirm an application launch".into());
            }
            Ok(json!({"ok":true}))
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn automation_android_binding_detects_reconnected_and_offline_devices() {
        let mut rows = json!([{"id":"emulator-5554","name":"Fixture","status":"online","transportId":"1","avdName":"FixtureAvd","type":"emulator"}]);
        let a = device_snapshot_from(&rows, "emulator-5554").unwrap();
        rows[0]["bootCompleted"] = json!(true);
        assert_eq!(a, device_snapshot_from(&rows, "emulator-5554").unwrap());
        rows[0]["transportId"] = json!("2");
        assert_ne!(
            a["revision"],
            device_snapshot_from(&rows, "emulator-5554").unwrap()["revision"]
        );
        for invalid in [
            Value::Null,
            json!(""),
            json!("0"),
            json!("-1"),
            json!("1;input"),
            json!("18446744073709551616"),
        ] {
            rows[0]["transportId"] = invalid;
            assert!(device_snapshot_from(&rows, "emulator-5554").is_err());
        }
        rows[0]["transportId"] = json!("2");
        rows[0]["status"] = json!("unauthorized");
        assert!(device_snapshot_from(&rows, "emulator-5554").is_err());
        assert!(device_snapshot_from(&rows, "other").is_err());
    }
    #[test]
    fn automation_android_paths_reject_traversal_control_and_storage_root_writes() {
        for p in [
            "/",
            "/sdcard/",
            "/sdcard/.",
            "/storage/emulated/0",
            "/system/app",
            "/sdcard/../data",
            "/sdcard/a\nb",
            "//system/app",
            "/storage//emulated/0",
            "//sdcard/",
        ] {
            assert!(remote_path(p, true).is_err(), "{p}");
        }
        assert!(remote_path("/", false).is_ok());
        assert!(remote_path("/sdcard/Documents/user's file.txt", true).is_ok());
    }
    #[test]
    fn automation_android_pull_rejects_special_files_and_changed_sizes() {
        let mut row =
            json!({"permissions":"-rw-------","size":10,"isDirectory":false,"isSymlink":false});
        assert!(check_pull_row(&row, &json!(10)).is_ok());
        assert!(check_pull_row(&row, &json!(11)).is_err());
        for kind in [
            "prw-------",
            "srw-------",
            "brw-------",
            "crw-------",
            "lrw-------",
            "drw-------",
        ] {
            row["permissions"] = json!(kind);
            assert!(check_pull_row(&row, &json!(10)).is_err(), "{kind}");
        }
    }
    #[test]
    fn automation_android_source_never_substitutes_a_link_target() {
        for kind in [
            "prw-------",
            "srw-------",
            "brw-------",
            "crw-------",
            "lrwxrwxrwx",
            "",
        ] {
            assert!(
                check_source_row(&json!({"permissions":kind,"isSymlink":false})).is_err(),
                "{kind}"
            );
        }
        assert!(check_source_row(&json!({"permissions":"-rw-------","isSymlink":true})).is_err());
        for kind in ["-rw-------", "drwx------"] {
            assert!(
                check_source_row(&json!({"permissions":kind,"isSymlink":false})).is_ok(),
                "{kind}"
            );
        }
    }
    #[test]
    fn automation_android_resolved_system_and_storage_roots_are_not_transfer_targets() {
        for p in [
            "/system/app/a",
            "/data/media/0/a",
            "/dev/block/a",
            "/storage/emulated/0",
            "/storage/ABCD-1234",
            "/data/local/tmp",
            "/data/user/0/app/file",
        ] {
            assert!(transfer_path(p).is_err(), "{p}");
        }
        for p in [
            "/storage/emulated/0/Download/a",
            "/storage/ABCD-1234/Music/a",
            "/data/local/tmp/a",
        ] {
            assert!(transfer_path(p).is_ok(), "{p}");
        }
    }
    #[test]
    fn automation_android_staged_copy_binds_bytes_and_download_never_overwrites() {
        let root = std::env::temp_dir().join(format!(
            "spale-automation-transfer-test-{}",
            crate::core::new_uuid()
        ));
        std::fs::create_dir(&root).unwrap();
        let source = root.join("source");
        std::fs::write(&source, b"reviewed").unwrap();
        let hash = file_fingerprint(source.to_str().unwrap()).unwrap()["sha256"]
            .as_str()
            .unwrap()
            .to_string();
        let stage = Stage {
            directory: root.clone(),
            path: root.join("stage"),
            guards: Vec::new(),
        };
        let held = stage_source(source.to_str().unwrap(), &hash, &stage).unwrap();
        assert!(std::fs::write(&stage.path, b"changed behind stream").is_err());
        std::fs::write(&source, b"changed").unwrap();
        assert_eq!(std::fs::read(&stage.path).unwrap(), b"reviewed");
        let changed = Stage {
            directory: root.clone(),
            path: root.join("changed-stage"),
            guards: Vec::new(),
        };
        assert!(stage_source(source.to_str().unwrap(), &hash, &changed).is_err());
        let destination = root.join("destination");
        std::fs::write(&destination, b"user work").unwrap();
        assert!(publish_new(File::open(&stage.path).unwrap(), &destination, 8).is_err());
        assert_eq!(std::fs::read(&destination).unwrap(), b"user work");
        let fresh = root.join("fresh");
        assert!(publish_new(File::open(&stage.path).unwrap(), &fresh, 7).is_err());
        assert!(!fresh.exists());
        publish_new(File::open(&stage.path).unwrap(), &fresh, 8).unwrap();
        assert_eq!(std::fs::read(&fresh).unwrap(), b"reviewed");
        let mut output = Vec::new();
        assert!(copy_bounded(&b"oversize"[..], &mut output, 3).is_err());
        assert!(output.is_empty());
        drop(held);
        drop(stage);
        drop(changed);
        std::fs::remove_dir_all(root).unwrap();
    }
}
