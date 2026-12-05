use super::{digest, field, Result};
use serde_json::{json, Value};
use std::{
    collections::BTreeMap,
    fs::{File, OpenOptions},
    io::Read,
    path::Path,
    sync::{Mutex, OnceLock},
    time::{Duration, Instant},
};
pub(super) struct Pinned {
    pub manifest: Value,
    pub bytes: Vec<u8>,
    _file: File,
    _parents: Vec<File>,
}
pub(super) fn pin(path: &Path, limit: u64) -> Result<Pinned> {
    use std::os::windows::{fs::OpenOptionsExt, io::AsRawHandle};
    use windows::Win32::{
        Foundation::HANDLE,
        Storage::FileSystem::{GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION},
    };
    let parents =
        crate::automation_browser::lock_directory(path.parent().ok_or("Missing source parent")?)?;
    let mut file = OpenOptions::new()
        .read(true)
        .share_mode(1)
        .custom_flags(0x00200000)
        .open(path)
        .map_err(|_| "Selected source is busy or unavailable")?;
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    unsafe { GetFileInformationByHandle(HANDLE(file.as_raw_handle()), &mut info) }
        .map_err(|_| "Source identity unavailable")?;
    if info.nNumberOfLinks != 1 || info.dwFileAttributes & 0x410 != 0 {
        return Err("Linked or non-file paste sources require manual review".into());
    }
    let length = file
        .metadata()
        .map_err(|_| "Source metadata unavailable")?
        .len();
    if length > limit {
        return Err("Selected source exceeds its bounded size limit".into());
    }
    let mut bytes = Vec::new();
    (&mut file)
        .take(limit + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "Cannot read selected source")?;
    if bytes.len() as u64 != length {
        return Err("Selected source changed".into());
    }
    let manifest = json!({"path":path,"bytes":length,"sha256":digest(&bytes),"identity":{"volume":info.dwVolumeSerialNumber,"high":info.nFileIndexHigh,"low":info.nFileIndexLow}});
    Ok(Pinned {
        manifest,
        bytes,
        _file: file,
        _parents: parents,
    })
}
#[derive(Clone)]
struct Capture {
    id: String,
    account: String,
    project: String,
    scope: String,
    manifest: Value,
    expires: Instant,
}
fn captures() -> &'static Mutex<BTreeMap<String, Capture>> {
    static CACHE: OnceLock<Mutex<BTreeMap<String, Capture>>> = OnceLock::new();
    CACHE.get_or_init(Default::default)
}
pub(super) fn register_capture(path: &str, bytes: &[u8], scope: &str) -> Result<String> {
    let account = crate::automation::current_account_binding().ok_or("No current account")?;
    let project = crate::project::current().ok_or("No current project")?;
    let pinned = pin(Path::new(path), 32 * 1024 * 1024)?;
    if pinned.bytes != bytes {
        return Err("Captured file changed before registration".into());
    }
    let id = crate::core::new_uuid();
    let mut rows = captures().lock().unwrap();
    rows.retain(|_, r| r.expires > Instant::now() && r.account == account && r.project == project);
    if rows.len() >= 32 {
        let oldest = rows
            .iter()
            .min_by_key(|(_, r)| r.expires)
            .map(|(id, _)| id.clone())
            .unwrap();
        rows.remove(&oldest);
    }
    rows.insert(
        id.clone(),
        Capture {
            id: id.clone(),
            account,
            project,
            scope: scope.into(),
            manifest: pinned.manifest,
            expires: Instant::now() + Duration::from_secs(1800),
        },
    );
    Ok(id)
}
pub(super) fn capture_list(root: &str) -> Result<Value> {
    let account = crate::automation::current_account_binding().ok_or("No current account")?;
    let project = crate::project::current().ok_or("No current project")?;
    let mut rows = captures().lock().unwrap();
    rows.retain(|_, r| r.expires > Instant::now() && r.account == account && r.project == project);
    Ok(
        json!({"captures":rows.values().filter(|r|crate::automation::check_path(r.manifest["path"].as_str().unwrap_or(""),root).is_ok()).map(|r|json!({"captureId":r.id,"scope":r.scope,"file":r.manifest})).collect::<Vec<_>>(),"source":"Successful native Browser captures in this app/account/project during the past thirty minutes"}),
    )
}
pub(super) fn capture(input: &Value, root: &str) -> Result<(Value, String, Option<Pinned>)> {
    let id = field(input, "captureId")?;
    let account = crate::automation::current_account_binding().ok_or("No current account")?;
    let project = crate::project::current().ok_or("No current project")?;
    let row = captures()
        .lock()
        .unwrap()
        .get(id)
        .filter(|r| r.expires > Instant::now() && r.account == account && r.project == project)
        .cloned()
        .ok_or("Select an unexpired captureId from browser_captures")?;
    let path = field(&row.manifest, "path")?;
    crate::automation::check_path(path, root)?;
    let pinned = pin(Path::new(path), 32 * 1024 * 1024)?;
    if row.manifest != pinned.manifest {
        return Err("The original captured file changed; capture the page again".into());
    }
    Ok((
        json!({"kind":"browser-capture","captureId":id,"scope":row.scope,"file":pinned.manifest}),
        path.into(),
        Some(pinned),
    ))
}
fn body(text: &str) -> String {
    let norm = text.trim_start_matches('\u{feff}');
    let regex = regex::Regex::new(r"(?s)\A---[ \t]*\r?\n(.*?)\r?\n---[ \t]*(?:\r?\n|\z)").unwrap();
    regex
        .find(norm)
        .map(|m| &norm[m.end()..])
        .unwrap_or(norm)
        .replace("\r\n", "\n")
}
pub(super) fn skill(input: &Value, root: &str) -> Result<(Value, String, Option<Pinned>)> {
    let kind = field(input, "source")?;
    if kind == "builtin" {
        let rows: Value = serde_json::from_str(include_str!(
            "../../src/shared/automation-builtin-skills.json"
        ))
        .map_err(|_| "Bundled Skill manifest unavailable")?;
        let id = field(input, "skillId")?;
        let row = rows
            .as_array()
            .unwrap()
            .iter()
            .find(|r| r["id"] == id)
            .ok_or("Select a bundled Skill id")?;
        let text = row["content"]
            .as_str()
            .filter(|text| text.len() <= 65536)
            .ok_or("Bundled Skill body is unavailable or oversized")?
            .to_owned();
        super::safe_text(&text)?;
        return Ok((
            json!({"kind":"builtin-skill","id":id,"title":row["title"],"sha256":digest(text.as_bytes())}),
            text,
            None,
        ));
    }
    let (path, selected) = if kind == "private" {
        let slug = field(input, "slug")?;
        if !crate::skillsfs::slug_ok(slug) {
            return Err("Invalid private Skill slug".into());
        }
        (
            crate::skillsfs::skills_dir().join(format!("{slug}.spaleskills")),
            json!({"kind":"private-skill","slug":slug}),
        )
    } else {
        let selected = crate::automation_content::selected_source_at(
            &crate::automation_content::skill_root(input, root)?,
            input,
        )?;
        (
            std::path::PathBuf::from(field(&selected, "path")?),
            selected,
        )
    };
    let pinned = pin(&path, 128 * 1024)?;
    if pinned.manifest["sha256"] != input["expectedSha256"] {
        return Err("Selected Skill bytes changed; read its exact source again".into());
    }
    let text = body(std::str::from_utf8(&pinned.bytes).map_err(|_| "Selected Skill is not UTF-8")?);
    Ok((
        json!({"kind":"skill","selected":selected,"file":pinned.manifest,"bodySha256":digest(text.as_bytes())}),
        text,
        Some(pinned),
    ))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn automation_terminal_insert_skill_body_matches_card_frontmatter_rules() {
        assert_eq!(
            body("\u{feff}--- \r\ntitle: Private\r\n---\t\r\n# Body\r\ntext"),
            "# Body\ntext"
        );
        assert_eq!(body("--- broken\ntext"), "--- broken\ntext");
    }
    #[test]
    fn automation_terminal_insert_source_pin_retains_exact_identity_and_refuses_links() {
        let dir = std::env::temp_dir().join(format!("spale-insert-{}", crate::core::new_uuid()));
        std::fs::create_dir(&dir).unwrap();
        let path = dir.join("source.md");
        std::fs::write(&path, b"exact").unwrap();
        let pinned = pin(&path, 8).unwrap();
        assert!(std::fs::write(&path, b"other").is_err());
        assert!(std::fs::rename(&path, dir.join("moved")).is_err());
        drop(pinned);
        std::fs::hard_link(&path, dir.join("alias")).unwrap();
        assert!(pin(&path, 8).is_err());
        std::fs::remove_dir_all(dir).unwrap();
    }
}
