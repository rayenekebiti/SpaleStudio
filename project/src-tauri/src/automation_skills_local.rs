use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    fs::{File, OpenOptions},
    io::{Read, Write},
    path::{Path, PathBuf},
};

const SKILL_LIMIT: usize = 128 * 1024;
fn digest(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}
fn revision(value: &Value) -> String {
    digest(value.to_string().as_bytes())
}
fn field<'a>(input: &'a Value, key: &str) -> Result<&'a str, String> {
    input[key]
        .as_str()
        .ok_or_else(|| format!("Missing Skills {key}"))
}
fn exact_fields(input: &Value, fields: &[&str]) -> Result<(), String> {
    let object = input
        .as_object()
        .ok_or("Skills arguments must be an object")?;
    if object.len() != fields.len() || object.keys().any(|key| !fields.contains(&key.as_str())) {
        return Err("Unexpected or missing Skills arguments".into());
    }
    Ok(())
}
fn hash_field(input: &Value, key: &str) -> Result<(), String> {
    let value = field(input, key)?;
    if value.len() != 64 || !value.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err("Skills requires an exact returned revision/hash".into());
    }
    Ok(())
}
fn safe_name(name: &str) -> bool {
    let stem = name.split('.').next().unwrap_or("").to_ascii_lowercase();
    crate::skillsfs::read_name_ok(name)
        && !name.ends_with(['.', ' '])
        && !name.contains(['*', '?', '"', '<', '>', '|'])
        && ![
            "con", "prn", "aux", "nul", "com1", "com2", "com3", "com4", "com5", "com6", "com7",
            "com8", "com9", "lpt1", "lpt2", "lpt3", "lpt4", "lpt5", "lpt6", "lpt7", "lpt8", "lpt9",
        ]
        .contains(&stem.as_str())
}
fn facts(file: &File, path: &Path, directory: bool) -> Result<Value, String> {
    use std::os::windows::io::AsRawHandle;
    use windows::Win32::{
        Foundation::HANDLE,
        Storage::FileSystem::{GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION},
    };
    let metadata = file
        .metadata()
        .map_err(|_| "Cannot inspect held Skills identity")?;
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    unsafe { GetFileInformationByHandle(HANDLE(file.as_raw_handle()), &mut info) }
        .map_err(|_| "Cannot identify held Skills file")?;
    if metadata.is_dir() != directory
        || (!directory && !metadata.is_file())
        || info.dwFileAttributes & 0x400 != 0
        || (!directory && info.nNumberOfLinks != 1)
    {
        return Err("Skills requires regular, unlinked files and folders".into());
    }
    let time = |value: std::io::Result<std::time::SystemTime>| {
        value
            .ok()
            .and_then(|v| v.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|v| v.as_nanos().to_string())
    };
    let mut value = json!({"path":path.to_string_lossy(),"created":time(metadata.created()),"directory":directory,"fileIdentity":[info.dwVolumeSerialNumber,info.nFileIndexHigh,info.nFileIndexLow]});
    if !directory {
        value["bytes"] = json!(metadata.len());
        value["modified"] = json!(time(metadata.modified()));
    }
    Ok(value)
}
fn open_leaf(path: &Path, remove: bool, limit: usize) -> Result<(File, Value, String), String> {
    use std::os::windows::fs::OpenOptionsExt;
    let mut options = OpenOptions::new();
    options.read(true).share_mode(1).custom_flags(0x00200000);
    if remove {
        options.access_mode(0x80000000 | 0x00010000);
    }
    let mut file = options
        .open(path)
        .map_err(|_| "Skills source is missing, busy or unavailable")?;
    let identity = facts(&file, path, false)?;
    if identity["bytes"].as_u64().unwrap_or(u64::MAX) > limit as u64 {
        return Err("Skills source exceeds its read limit".into());
    }
    let mut bytes = Vec::new();
    (&mut file)
        .take(limit as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "Cannot read held Skills source")?;
    if bytes.len() > limit {
        return Err("Skills source exceeds its read limit".into());
    }
    let content = String::from_utf8(bytes).map_err(|_| "Skills source must be UTF-8")?;
    Ok((file, identity, content))
}
fn pinned_folder(path: &Path) -> Result<File, String> {
    use std::os::windows::fs::OpenOptionsExt;
    let file = OpenOptions::new()
        .read(true)
        .share_mode(1)
        .custom_flags(0x02000000 | 0x00200000)
        .open(path)
        .map_err(|_| "Skills folder is busy or unavailable")?;
    facts(&file, path, true)?;
    Ok(file)
}

fn body_replacement(current: &str, body: &str) -> Result<String, String> {
    if body.len() > SKILL_LIMIT || body.contains('\0') {
        return Err("Skills body exceeds 128 KiB or contains NUL".into());
    }
    let without_bom = current.strip_prefix('\u{feff}').unwrap_or(current);
    let start = current.len() - without_bom.len();
    let mut header_end = None;
    if without_bom.trim_start().starts_with("---")
        && !without_bom
            .lines()
            .next()
            .is_some_and(|line| line.trim() == "---")
    {
        return Err("Ambiguous existing front matter requires an editor review first".into());
    }
    if without_bom
        .lines()
        .next()
        .is_some_and(|line| line.trim() == "---")
    {
        let mut consumed = start;
        for (index, line) in without_bom.split_inclusive('\n').enumerate() {
            consumed += line.len();
            if index > 0 && matches!(line.trim(), "---" | "...") {
                header_end = Some(consumed);
                break;
            }
        }
        if header_end.is_none() {
            return Err(
                "Existing Skills front matter is incomplete; repair it in the editor first".into(),
            );
        }
    }
    if header_end.is_none()
        && body
            .trim_start_matches('\u{feff}')
            .trim_start()
            .starts_with("---")
    {
        return Err("This body-only update cannot add provider front matter".into());
    }
    let prefix = header_end.map(|end| &current[..end]).unwrap_or("");
    let join = if !prefix.is_empty() && !prefix.ends_with('\n') {
        "\n"
    } else {
        ""
    };
    let result = format!("{prefix}{join}{body}");
    if result.len() > SKILL_LIMIT {
        return Err("Complete Skills file exceeds 128 KiB".into());
    }
    Ok(result)
}
fn user_input(name: &str, input: &Value) -> Result<(), String> {
    let updating = name == "skill_user_update";
    exact_fields(
        input,
        if updating {
            &[
                "source",
                "sourceId",
                "expectedSourceRevision",
                "expectedSha256",
                "content",
            ]
        } else {
            &[
                "source",
                "sourceId",
                "expectedSourceRevision",
                "expectedSha256",
            ]
        },
    )?;
    if !matches!(
        input["source"].as_str(),
        Some("user_claude" | "user_codex" | "user_agents")
    ) {
        return Err("Choose a fixed user Claude, Codex or agents Skills source".into());
    }
    for key in ["sourceId", "expectedSourceRevision", "expectedSha256"] {
        hash_field(input, key)?;
    }
    if updating {
        field(input, "content")?;
    }
    Ok(())
}
fn user_review(
    name: &str,
    input: &Value,
    account: &str,
    row: &Value,
    identity: &Value,
    current: &str,
) -> Result<Value, String> {
    if !safe_name(field(row, "name")?)
        || identity["path"] != row["path"]
        || revision(identity) != input["expectedSourceRevision"]
        || digest(current.as_bytes()) != input["expectedSha256"]
    {
        return Err(
            "The selected installed Skills identity or bytes changed; list/read it again".into(),
        );
    }
    let replacement = if name == "skill_user_update" {
        Some(body_replacement(current, field(input, "content")?)?)
    } else {
        None
    };
    Ok(
        json!({"accountBinding":account,"source":row,"heldIdentity":identity,"sha256":digest(current.as_bytes()),"currentContent":current,"replacementContent":replacement,
        "scope":"Persistent instructions for this OS user, affecting future provider sessions in all projects",
        "effect":if replacement.is_some(){"Replace only this existing SKILL.md instruction body; preserve existing front matter. Keep the original exact file under a sibling recovery name."}else{"Retire only this existing SKILL.md to a sibling recovery name. Keep its folder, other providers, assets and configuration."},
        "providerConfigurationChanged":false,"hooksInstalled":false,"network":false} ),
    )
}
struct UserCapture {
    _parents: Vec<File>,
    file: File,
    path: PathBuf,
    review: Value,
}
fn user_capture(
    name: &str,
    input: &Value,
    root: &str,
    account: &str,
    remove: bool,
) -> Result<UserCapture, String> {
    user_input(name, input)?;
    let source_root = crate::automation_content::skill_root(input, root)?;
    user_capture_at(name, input, &source_root, account, remove)
}
fn user_capture_at(
    name: &str,
    input: &Value,
    source_root: &Path,
    account: &str,
    remove: bool,
) -> Result<UserCapture, String> {
    user_input(name, input)?;
    let row = crate::automation_content::selected_source_at(source_root, input)?;
    let path = PathBuf::from(field(&row, "path")?);
    let parents = crate::automation_browser::lock_directory(
        path.parent().ok_or("Skills parent unavailable")?,
    )?;
    let (file, identity, current) = open_leaf(&path, remove, SKILL_LIMIT)?;
    let review = user_review(name, input, account, &row, &identity, &current)?;
    Ok(UserCapture {
        _parents: parents,
        file,
        path,
        review,
    })
}

pub fn handles(name: &str) -> bool {
    matches!(
        name,
        "skill_user_update" | "skill_user_uninstall"
    )
}
fn current_account() -> Result<String, String> {
    crate::automation::current_account_binding()
        .ok_or("Skills requires a currently verified app account".into())
}
pub fn preflight(name: &str, input: &Value, root: &str) -> Result<Value, String> {
    if !handles(name) {
        return Err("Unknown local Skills operation".into());
    }
    let account = current_account()?;
    if name.starts_with("skill_user_") {
        return Ok(user_capture(name, input, root, &account, false)?.review);
    }
    Err("Unknown local Skills operation".into())
}

pub(crate) fn rename_held(file: &File, name: &std::ffi::OsStr) -> Result<(), String> {
    use std::os::windows::{ffi::OsStrExt, io::AsRawHandle};
    use windows::Win32::Storage::FileSystem::FILE_RENAME_INFO;
    #[repr(C)]
    struct IoStatus {
        status: usize,
        information: usize,
    }
    #[link(name = "ntdll")]
    unsafe extern "system" {
        fn NtSetInformationFile(
            file: *mut std::ffi::c_void,
            status: *mut IoStatus,
            information: *const std::ffi::c_void,
            length: u32,
            class: u32,
        ) -> i32;
    }
    let name: Vec<u16> = name.encode_wide().collect();
    let size = std::mem::size_of::<FILE_RENAME_INFO>() + name.len() * 2;
    let mut buf = vec![0usize; size.div_ceil(std::mem::size_of::<usize>())];
    let status = unsafe {
        let p = buf.as_mut_ptr().cast::<FILE_RENAME_INFO>();
        std::ptr::write(p, FILE_RENAME_INFO::default());
        (*p).Anonymous.ReplaceIfExists = false;
        (*p).FileNameLength = (name.len() * 2) as u32;
        std::ptr::copy_nonoverlapping(name.as_ptr(), (*p).FileName.as_mut_ptr(), name.len());
        let mut io = IoStatus {
            status: 0,
            information: 0,
        };
        NtSetInformationFile(file.as_raw_handle(), &mut io, p.cast(), size as u32, 10)
    };
    if status < 0 {
        Err("Skills publication destination changed or is busy".into())
    } else {
        Ok(())
    }
}
pub(crate) fn discard_held(file: &File) -> Result<(), String> {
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
    unsafe {
        SetFileInformationByHandle(
            HANDLE(file.as_raw_handle()),
            FileDispositionInfo,
            &info as *const _ as *const std::ffi::c_void,
            std::mem::size_of_val(&info) as u32,
        )
    }
    .map_err(|_| "Inactive Skills staging data was retained".into())
}
pub(crate) fn stage_file(path: &Path, content: &str) -> Result<File, String> {
    use std::os::windows::fs::OpenOptionsExt;
    let mut file = OpenOptions::new()
        .read(true)
        .write(true)
        .access_mode(0x80000000 | 0x40000000 | 0x00010000)
        .share_mode(0)
        .create_new(true)
        .custom_flags(0x00200000)
        .open(path)
        .map_err(|_| "Cannot reserve new Skills staging file")?;
    if file
        .write_all(content.as_bytes())
        .and_then(|_| file.sync_all())
        .is_err()
    {
        let _ = discard_held(&file);
        return Err("Cannot save new Skills bytes; existing instructions were preserved".into());
    }
    Ok(file)
}
fn apply_user(captured: UserCapture, review: &Value) -> Result<Value, String> {
    apply_user_checked(captured, review, || Ok(()))
}
fn apply_user_checked(
    captured: UserCapture,
    review: &Value,
    authorized: impl Fn() -> Result<(), String>,
) -> Result<Value, String> {
    apply_user_with(captured, review, authorized, |_| {})
}
fn apply_user_with(
    captured: UserCapture,
    review: &Value,
    authorized: impl Fn() -> Result<(), String>,
    before_publish: impl FnOnce(&Path),
) -> Result<Value, String> {
    if captured.review != *review {
        return Err("Installed Skills changed after native review".into());
    }
    let parent = captured.path.parent().ok_or("Skills parent unavailable")?;
    let recovery = parent.join(format!(".spale-skill-recovery-{}", crate::core::new_uuid()));
    let target = captured
        .path
        .file_name()
        .ok_or("Skills filename unavailable")?;
    let mut stage = None;
    if let Some(content) = review["replacementContent"].as_str() {
        stage = Some(stage_file(
            &parent.join(format!(".spale-skill-stage-{}", crate::core::new_uuid())),
            content,
        )?);
    }
    let result = (|| {
        authorized()?;
        rename_held(&captured.file, recovery.file_name().unwrap())?;
        before_publish(&captured.path);
        if let Some(stage) = stage.as_ref() {
            if let Err(error) = rename_held(stage, target) {
                return if rename_held(&captured.file, target).is_ok() {
                    Err(format!("{error}; original instructions were restored"))
                } else {
                    Err(format!("{error}; original instructions remain at {}; a concurrent target was preserved",recovery.display()))
                };
            }
        }
        Ok(
            json!({"updated":stage.is_some(),"uninstalled":stage.is_none(),"path":captured.path,"sha256":review["replacementContent"].as_str().map(|s|digest(s.as_bytes())),"recoveryPath":recovery,"recoverySha256":review["sha256"],"configurationChanged":false,"network":false}),
        )
    })();
    if result.is_err() {
        if let Some(stage) = stage.as_ref() {
            let _ = discard_held(stage);
        }
    }
    result
}

pub fn execute(name: &str, input: &Value, root: &str, review: &Value) -> Result<Value, String> {
    if !handles(name) {
        return Err("Unknown local Skills operation".into());
    }
    let account = current_account()?;
    if name.starts_with("skill_user_") {
        let captured = user_capture(name, input, root, &account, true)?;
        if current_account()? != account {
            return Err("Skills account changed before publication".into());
        }
        return apply_user_checked(captured, review, || {
            if current_account()? != account {
                return Err("Skills account changed before instruction mutation".into());
            }
            Ok(())
        });
    }
    Err("Unknown local Skills operation".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    fn fixture() -> PathBuf {
        let path =
            std::env::temp_dir().join(format!("spale-local-skills-{}", crate::core::new_uuid()));
        fs::create_dir(&path).unwrap();
        path
    }
    fn input_for(path: &Path, content: Option<&str>) -> Value {
        let (_file, identity, current) = open_leaf(path, false, SKILL_LIMIT).unwrap();
        let source_id = revision(&json!([
            "user/claude",
            path.to_string_lossy()
                .replace('\\', "/")
                .trim_end_matches('/')
                .to_lowercase()
        ]));
        let mut input = json!({"source":"user_claude","sourceId":source_id,"expectedSourceRevision":revision(&identity),"expectedSha256":digest(current.as_bytes())});
        if let Some(content) = content {
            input["content"] = json!(content);
        }
        input
    }
    #[test]
    fn automation_local_skills_body_and_inputs_cannot_change_provider_options() {
        let before = "\u{feff}---\r\nname: old\r\nhooks: existing\r\n---\r\nold";
        assert_eq!(
            body_replacement(before, "new").unwrap(),
            "\u{feff}---\r\nname: old\r\nhooks: existing\r\n---\r\nnew"
        );
        assert!(body_replacement("plain", "  ---\nhooks: new\n---\n").is_err());
        assert!(body_replacement("---\nname: incomplete", "new").is_err());
        assert!(body_replacement("plain", &"x".repeat(SKILL_LIMIT + 1)).is_err());
        for name in [
            "../other",
            "CON",
            "nul.txt",
            "bad.",
            "a:stream",
            "trailing ",
            "bad?name",
        ] {
            assert!(!safe_name(name));
        }
        assert!(safe_name("Mixed_Case Skill"));
        let mut input = json!({"source":"user_claude","sourceId":"a".repeat(64),"expectedSourceRevision":"b".repeat(64),"expectedSha256":"c".repeat(64),"content":"new"});
        assert!(user_input("skill_user_update", &input).is_ok());
        input["path"] = json!("C:/other");
        assert!(user_input("skill_user_update", &input).is_err());
        input.as_object_mut().unwrap().remove("path");
        input["source"] = json!("project_claude");
        assert!(user_input("skill_user_update", &input).is_err());
    }
    #[test]
    fn automation_local_skills_update_and_uninstall_preserve_exact_recovery_and_assets() {
        let root = fixture();
        let folder = root.join("Mixed_Case Skill");
        fs::create_dir(&folder).unwrap();
        let path = folder.join("SKILL.md");
        let original = "---\nname: fixture\n---\noriginal";
        fs::write(&path, original).unwrap();
        fs::write(folder.join("asset.txt"), "keep").unwrap();
        let input = input_for(&path, Some("changed"));
        let review = user_capture_at("skill_user_update", &input, &root, "account-a", false)
            .unwrap()
            .review;
        let capture =
            user_capture_at("skill_user_update", &input, &root, "account-a", true).unwrap();
        assert!(fs::write(&path, "concurrent edit").is_err());
        let result = apply_user(capture, &review).unwrap();
        assert_eq!(result["updated"], true);
        assert_eq!(
            fs::read_to_string(&path).unwrap(),
            "---\nname: fixture\n---\nchanged"
        );
        assert_eq!(
            fs::read_to_string(result["recoveryPath"].as_str().unwrap()).unwrap(),
            original
        );
        assert_eq!(
            fs::read_to_string(folder.join("asset.txt")).unwrap(),
            "keep"
        );
        assert!(user_capture_at("skill_user_update", &input, &root, "account-a", false).is_err());
        let input = input_for(&path, None);
        let review = user_capture_at("skill_user_uninstall", &input, &root, "account-a", false)
            .unwrap()
            .review;
        let result = apply_user(
            user_capture_at("skill_user_uninstall", &input, &root, "account-a", true).unwrap(),
            &review,
        )
        .unwrap();
        assert_eq!(result["uninstalled"], true);
        assert!(!path.exists());
        assert_eq!(
            fs::read_to_string(result["recoveryPath"].as_str().unwrap()).unwrap(),
            "---\nname: fixture\n---\nchanged"
        );
        assert!(folder.join("asset.txt").exists());
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn automation_local_skills_reject_changed_account_links_and_preserve_publication_races() {
        let root = fixture();
        let folder = root.join("test");
        fs::create_dir(&folder).unwrap();
        let path = folder.join("SKILL.md");
        fs::write(&path, "old").unwrap();
        let input = input_for(&path, Some("new"));
        let review = user_capture_at("skill_user_update", &input, &root, "account-a", false)
            .unwrap()
            .review;
        assert!(apply_user(
            user_capture_at("skill_user_update", &input, &root, "account-b", true).unwrap(),
            &review
        )
        .is_err());
        assert_eq!(fs::read_to_string(&path).unwrap(), "old");
        let capture =
            user_capture_at("skill_user_update", &input, &root, "account-a", true).unwrap();
        let error = apply_user_with(
            capture,
            &review,
            || Ok(()),
            |target| {
                fs::write(target, "concurrent replacement").unwrap();
            },
        )
        .unwrap_err();
        assert!(error.contains("concurrent target was preserved"));
        assert_eq!(fs::read_to_string(&path).unwrap(), "concurrent replacement");
        let recovery: Vec<_> = fs::read_dir(&folder)
            .unwrap()
            .flatten()
            .filter(|entry| {
                entry
                    .file_name()
                    .to_string_lossy()
                    .starts_with(".spale-skill-recovery-")
            })
            .collect();
        assert_eq!(recovery.len(), 1);
        assert_eq!(fs::read_to_string(recovery[0].path()).unwrap(), "old");
        let alias = folder.join("alias");
        fs::hard_link(&path, &alias).unwrap();
        assert!(open_leaf(&path, false, SKILL_LIMIT).is_err());
        fs::remove_dir_all(root).unwrap();
    }
}
