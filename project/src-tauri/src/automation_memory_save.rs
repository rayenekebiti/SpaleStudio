use super::*;
use std::{
    collections::{BTreeMap, BTreeSet},
    fs::{self, File, OpenOptions},
    io::{Read, Seek, SeekFrom, Write},
    time::{Duration, Instant},
};

const MAX_FILES: usize = 512;
const MAX_TOTAL: usize = 16 * 1024 * 1024;
const MAX_HUBS: usize = 32;
const MAX_FILE: u64 = 4 * 1024 * 1024;

struct Leaf {
    path: PathBuf,
    file: File,
    raw: String,
    next: Option<String>,
}
struct Hub {
    root: PathBuf,
    dir: PathBuf,
    names: BTreeSet<String>,
}
struct Save {
    leaves: BTreeMap<PathBuf, Leaf>,
    hubs: Vec<Hub>,
    _parents: Vec<File>,
    path: PathBuf,
    target: PathBuf,
    renames: bool,
    old_title: String,
    title: String,
    body: String,
    trimmed: bool,
    section: String,
    relinked: Vec<Value>,
    collision: bool,
}

fn regular(file: &File) -> Result<(), String> {
    let meta = file
        .metadata()
        .map_err(|_| "Cannot inspect the held Memory file")?;
    if !meta.is_file() || meta.len() > MAX_FILE {
        return Err("Memory save requires regular files no larger than 4 MiB".into());
    }
    #[cfg(windows)]
    {
        use std::os::windows::{fs::MetadataExt, io::AsRawHandle};
        use windows::Win32::{
            Foundation::HANDLE,
            Storage::FileSystem::{GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION},
        };
        let mut info = BY_HANDLE_FILE_INFORMATION::default();
        if meta.file_attributes() & 0x400 != 0
            || unsafe { GetFileInformationByHandle(HANDLE(file.as_raw_handle()), &mut info) }
                .is_err()
            || info.nNumberOfLinks != 1
        {
            return Err(
                "Linked or hard-linked Memory files require the app's manual workflow".into(),
            );
        }
    }
    Ok(())
}
fn opened(path: &Path, delete: bool) -> Result<Leaf, String> {
    let mut options = OpenOptions::new();
    options.read(true).write(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.share_mode(0).custom_flags(0x00200000);
        if delete {
            options.access_mode(0x80000000 | 0x40000000 | 0x00010000);
        }
    }
    #[cfg(not(windows))]
    {
        let _ = delete;
        return Err("Scoped Memory saves require the Windows build".into());
    }
    let mut file = options
        .open(path)
        .map_err(|_| "A Memory file is busy or unavailable; no reviewed content was changed")?;
    regular(&file)?;
    let mut bytes = Vec::new();
    (&mut file)
        .take(MAX_FILE + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "Cannot read exact Memory file")?;
    if bytes.len() as u64 > MAX_FILE {
        return Err("Memory file exceeds the 4 MiB bound".into());
    }
    let raw = String::from_utf8(bytes).map_err(|_| "Memory save requires complete UTF-8 files")?;
    Ok(Leaf {
        path: path.into(),
        file,
        raw,
        next: None,
    })
}
fn safe_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 240
        && !name.ends_with(['.', ' '])
        && !name.contains(['/', '\\', ':', '\0', '<', '>', '"', '|', '?', '*'])
        && !name.chars().any(char::is_control)
}
fn names(dir: &Path, started: Instant) -> Result<BTreeSet<String>, String> {
    let mut names = BTreeSet::new();
    let mut count = 0;
    for entry in fs::read_dir(dir).map_err(|_| "Cannot inspect the complete Memory folder")? {
        count += 1;
        if count > 2000 || started.elapsed() > Duration::from_secs(10) {
            return Err("Memory save exceeds its bounded folder scan".into());
        }
        let entry = entry.map_err(|_| "Memory folder changed while scanning")?;
        let name = entry
            .file_name()
            .into_string()
            .map_err(|_| "Memory filenames must be valid Unicode")?;
        if !safe_name(&name) {
            return Err("Memory contains an ambiguous filename".into());
        }
        if name.to_ascii_lowercase().ends_with(".md") {
            if !names.insert(name) {
                return Err("Duplicate Memory filename".into());
            }
        }
    }
    Ok(names)
}
fn add_leaf(save: &mut Save, path: &Path, delete: bool) -> Result<(), String> {
    if save.leaves.contains_key(path) {
        return Ok(());
    }
    if save.leaves.len() >= MAX_FILES {
        return Err("Memory save supports at most 512 affected source files".into());
    }
    let leaf = opened(path, delete)?;
    if save
        .leaves
        .values()
        .map(|leaf| leaf.raw.len())
        .sum::<usize>()
        + leaf.raw.len()
        > MAX_TOTAL
    {
        return Err("Memory save supports at most 16 MiB of source content".into());
    }
    save.leaves.insert(path.into(), leaf);
    Ok(())
}
fn same_path(a: &Path, b: &Path) -> bool {
    a.to_string_lossy()
        .eq_ignore_ascii_case(&b.to_string_lossy())
}
fn scoped_hub(hub: &Path, root: &str) -> Result<Vec<File>, String> {
    crate::automation::check_path(&hub.to_string_lossy(), root)?;
    let dir = hub.join(HUB_DIR);
    let parents = crate::automation_browser::lock_directory(&dir)?;
    crate::automation::check_path(&dir.to_string_lossy(), root)?;
    publication_ready(&hub.to_string_lossy())?;
    Ok(parents)
}
fn prepare(
    root: &str,
    path: &Path,
    draft: &Value,
    loaded: Option<&Value>,
    registered: &[String],
) -> Result<Save, String> {
    if draft
        .as_object()
        .is_none_or(|o| o.len() != 2 || o.keys().any(|k| !matches!(k.as_str(), "title" | "body")))
    {
        return Err("Memory save accepts exactly title and body".into());
    }
    let title = draft["title"]
        .as_str()
        .filter(|s| !s.trim().is_empty() && s.len() <= 4096)
        .ok_or("Invalid Memory title")?
        .trim()
        .to_owned();
    let body = draft["body"]
        .as_str()
        .filter(|s| s.len() <= 256 * 1024)
        .ok_or("Memory draft exceeds 256 KiB")?
        .to_owned();
    if registered.len() > MAX_HUBS {
        return Err("Memory save supports at most 32 configured hubs".into());
    }
    crate::automation::check_path(&path.to_string_lossy(), root)?;
    let input_parents =
        crate::automation_browser::lock_directory(path.parent().ok_or("Missing Memory parent")?)?;
    let resolved =
        dunce::canonicalize(path).map_err(|_| "The selected Memory note is unavailable")?;
    let path = resolved.as_path();
    crate::automation::check_path(&path.to_string_lossy(), root)?;
    let dir = path.parent().ok_or("Missing Memory folder")?;
    if dir.file_name().and_then(|s| s.to_str()) != Some(HUB_DIR)
        || path
            .extension()
            .and_then(|s| s.to_str())
            .is_none_or(|s| !s.eq_ignore_ascii_case("md"))
    {
        return Err("Scoped saves require an existing top-level Memory note.".into());
    }
    let hub = dir.parent().ok_or("Missing Memory hub")?;
    let selected = registered
        .iter()
        .find(|h| dunce::canonicalize(h).is_ok_and(|p| same_path(&p, hub)))
        .ok_or("This Memory hub is no longer registered")?;
    let mut save = Save {
        leaves: BTreeMap::new(),
        hubs: vec![],
        _parents: scoped_hub(hub, root)?,
        path: path.into(),
        target: path.into(),
        renames: false,
        old_title: String::new(),
        title,
        body,
        trimmed: false,
        section: String::new(),
        relinked: vec![],
        collision: false,
    };
    save._parents.extend(input_parents);
    add_leaf(&mut save, path, true)?;
    let front = split_front(&save.leaves[path].raw, path);
    if let Some(loaded) = loaded {
        if loaded.to_string().len() > 5 * 1024 * 1024
            || loaded["id"]
                .as_str()
                .is_none_or(|id| !same_path(Path::new(id), path))
            || loaded["title"] != front.title
            || loaded["body"] != front.body
        {
            return Err("The loaded Memory baseline differs from disk; reopen or resolve the draft before saving. Nothing was written".into());
        }
    }
    save.old_title = front.title.clone();
    save.trimmed = front.truncated;
    let next = compose_note_keeping(&save.title, &front.extras, &save.body);
    if next.len() > MAX_FILE as usize {
        return Err("Composed Memory exceeds 4 MiB".into());
    }
    save.leaves.get_mut(path).unwrap().next = Some(next);
    save.target = path.with_file_name(format!("{}.md", safe_file_name(&save.title)));
    if !safe_name(
        save.target
            .file_name()
            .unwrap()
            .to_str()
            .ok_or("Invalid Memory title filename")?,
    ) {
        return Err("The title cannot become a safe Memory filename".into());
    }
    let wants_rename = !same_path(&save.target, path)
        && !save
            .old_title
            .trim()
            .eq_ignore_ascii_case(save.title.trim());
    save.collision = wants_rename
        && match fs::symlink_metadata(&save.target) {
            Ok(_) => true,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => false,
            Err(_) => return Err("Cannot inspect Memory rename destination".into()),
        };
    save.renames = wants_rename && !save.collision;
    let hubs = if save.renames {
        registered.to_vec()
    } else {
        vec![selected.clone()]
    };
    let started = Instant::now();
    for h in hubs {
        let root_path = dunce::canonicalize(&h).map_err(|_| {
            "A configured Memory hub is unavailable; full relinking cannot be proven"
        })?;
        if save
            .hubs
            .iter()
            .any(|entry| same_path(&entry.root, &root_path))
        {
            continue;
        }
        save._parents.extend(scoped_hub(Path::new(&h),root).map_err(|e|format!("The complete title/link update requires this configured hub inside the current grant: {h}. {e}"))?);
        let d = root_path.join(HUB_DIR);
        let set = names(&d, started)?;
        if save.renames {
            for name in &set {
                add_leaf(&mut save, &d.join(name), false)?;
            }
        }
        save.hubs.push(Hub {
            root: root_path,
            dir: d,
            names: set,
        });
    }
    let index = dir.join(INDEX_FILE);
    add_leaf(&mut save, &index, false)?;
    let mut doc: Value =
        serde_json::from_str(save.leaves[&index].raw.trim_start_matches('\u{feff}'))
            .map_err(|_| "Memory index is invalid; repair it in the app first")?;
    if !doc.is_object() {
        return Err("Memory index must be an object".into());
    }
    let mut sections = doc["sections"].as_array().cloned().unwrap_or_default();
    for area in AREAS {
        if !sections.iter().any(|s| {
            s["name"]
                .as_str()
                .is_some_and(|n| n.trim().eq_ignore_ascii_case(area))
        }) {
            sections.push(json!({"id":area_id(area),"name":area,"memoryFiles":[]}));
        }
    }
    let old_name = path.file_name().unwrap().to_string_lossy();
    let new_name = save.target.file_name().unwrap().to_string_lossy();
    for section in &mut sections {
        let section_name = section["name"].as_str().unwrap_or("").to_owned();
        if let Some(files) = section["memoryFiles"].as_array_mut() {
            for name in files {
                if name
                    .as_str()
                    .is_some_and(|n| n.eq_ignore_ascii_case(&old_name))
                {
                    if save.section.is_empty() {
                        save.section = section_name.clone();
                    }
                    if save.renames {
                        *name = json!(new_name);
                    }
                }
            }
        }
    }
    doc["sections"] = json!(sections);
    let next = serde_json::to_string_pretty(&doc).map_err(|_| "Cannot encode Memory index")?;
    if next.len() > MAX_FILE as usize {
        return Err("Memory index exceeds 4 MiB".into());
    }
    if serde_json::from_str::<Value>(&save.leaves[&index].raw)
        .ok()
        .as_ref()
        != Some(&doc)
    {
        save.leaves.get_mut(&index).unwrap().next = Some(next);
    }
    if save.renames && !save.old_title.trim().is_empty() {
        let has_old_elsewhere = save
            .hubs
            .iter()
            .filter(|h| !same_path(&h.root, hub))
            .any(|h| {
                h.names.iter().any(|n| {
                    split_front(&save.leaves[&h.dir.join(n)].raw, &h.dir.join(n))
                        .title
                        .eq_ignore_ascii_case(save.old_title.trim())
                })
            });
        for h in &save.hubs {
            let own = same_path(&h.root, hub);
            if !own
                && (has_old_elsewhere
                    || h.names.iter().any(|n| {
                        split_front(&save.leaves[&h.dir.join(n)].raw, &h.dir.join(n))
                            .title
                            .eq_ignore_ascii_case(save.title.trim())
                    }))
            {
                continue;
            }
            for name in &h.names {
                let p = h.dir.join(name);
                if same_path(&p, path) {
                    continue;
                }
                let leaf = save.leaves.get_mut(&p).unwrap();
                if let Some(next) = rewrite_links(&leaf.raw, &save.old_title, &save.title) {
                    if next.len() > MAX_FILE as usize {
                        return Err("A relinked Memory note exceeds 4 MiB".into());
                    }
                    save.relinked
                        .push(json!({"id":as_id(&p),"title":split_front(&leaf.raw,&p).title}));
                    leaf.next = Some(next);
                }
            }
        }
    }
    let meta = dir.join(META_DIR);
    save._parents
        .extend(crate::automation_browser::lock_directory(&meta)?);
    crate::automation::check_path(&meta.to_string_lossy(), root)?;
    let changes = meta.join(crate::memchange::CHANGES_FILE);
    match fs::symlink_metadata(&changes) {
        Ok(_) => add_leaf(&mut save, &changes, false)?,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(_) => return Err("Memory change log cannot be inspected".into()),
    }
    Ok(save)
}
fn rename_held(file: &File, name: &std::ffi::OsStr) -> Result<(), String> {
    #[cfg(windows)]
    {
        use std::os::windows::{ffi::OsStrExt, io::AsRawHandle};
        use windows::Win32::Storage::FileSystem::FILE_RENAME_INFO;
        #[repr(C)]
        struct IoStatusBlock {
            status: usize,
            information: usize,
        }
        #[link(name = "ntdll")]
        unsafe extern "system" {
            fn NtSetInformationFile(
                file: *mut std::ffi::c_void,
                status: *mut IoStatusBlock,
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
            let mut io = IoStatusBlock {
                status: 0,
                information: 0,
            };
            NtSetInformationFile(file.as_raw_handle(), &mut io, p.cast(), size as u32, 10)
        };
        if status < 0 {
            return Err(
                "Memory rename destination changed or is busy; no note bytes were replaced".into(),
            );
        }
        Ok(())
    }
    #[cfg(not(windows))]
    {
        let _ = (file, name);
        Err("Scoped Memory rename requires Windows".into())
    }
}
fn write_held(file: &mut File, bytes: &[u8]) -> Result<(), String> {
    file.seek(SeekFrom::Start(0))
        .and_then(|_| file.write_all(bytes))
        .and_then(|_| file.set_len(bytes.len() as u64))
        .and_then(|_| file.sync_all())
        .map_err(|_| "An exact held Memory write could not finish".into())
}
fn publish(mut save: Save, root: &str, emit: bool) -> Result<Value, String> {
    let started = Instant::now();
    for h in &save.hubs {
        publication_ready(&h.root.to_string_lossy())?;
        crate::automation::check_path(&h.dir.to_string_lossy(), root)?;
        if names(&h.dir, started)? != h.names {
            return Err("The Memory note set changed before save; nothing was written".into());
        }
    }
    let hub = save
        .path
        .parent()
        .unwrap()
        .parent()
        .unwrap()
        .to_string_lossy()
        .into_owned();
    let kind = if save.renames { "renamed" } else { "updated" };
    let summary = if save.renames {
        format!(
            "renamed from {}; {} note(s) relinked",
            save.old_title,
            save.relinked.len()
        )
    } else {
        "saved".into()
    };
    let change = crate::memchange::Change::new(&hub, kind, &save.title, "automation")
        .with_summary(&summary)
        .with_links(outgoing_links(&save.body))
        .with_section(&save.section);
    let line = crate::memchange::to_value(&change).to_string();
    let changes = save
        .path
        .parent()
        .unwrap()
        .join(META_DIR)
        .join(crate::memchange::CHANGES_FILE);
    let old = save
        .leaves
        .get(&changes)
        .map(|l| l.raw.as_str())
        .unwrap_or("");
    let old = if old.len() > 192 * 1024 {
        let mut keep = Vec::new();
        let mut bytes = 0;
        for line in old.lines().rev().filter(|l| !l.trim().is_empty()) {
            if keep.len() >= 1000 || bytes + line.len() + 1 > 96 * 1024 {
                break;
            }
            bytes += line.len() + 1;
            keep.push(line);
        }
        keep.reverse();
        keep.join("\n")
    } else {
        old.trim_end_matches('\n').into()
    };
    let log = if old.is_empty() {
        format!("{line}\n")
    } else {
        format!("{old}\n{line}\n")
    };
    let recovery = save
        .path
        .parent()
        .unwrap()
        .join(format!(".spalecontest-memory-save-{}", core::new_uuid()));
    fs::create_dir(&recovery)
        .map_err(|_| "Cannot create exact Memory recovery folder; nothing was written")?;
    let _recovery = crate::automation_browser::lock_directory(&recovery)?;
    let mut manifest = Vec::new();
    let mut recovery_files = Vec::new();
    for (i, leaf) in save
        .leaves
        .values()
        .filter(|l| l.next.is_some() || l.path == changes)
        .enumerate()
    {
        let name = format!("{i}.before");
        let mut backup = crate::automation_browser::create_new_file(&recovery.join(&name))
            .map_err(|_| "Cannot create Memory recovery copy; nothing was written")?;
        backup
            .write_all(leaf.raw.as_bytes())
            .and_then(|_| backup.sync_all())
            .map_err(|_| "Cannot finish Memory recovery copy; nothing was written")?;
        manifest.push(json!({"path":leaf.path,"copy":name}));
        recovery_files.push(backup);
    }
    let mut record = crate::automation_browser::create_new_file(&recovery.join("manifest.json"))
        .map_err(|_| "Cannot write Memory recovery manifest")?;
    record.write_all(json!({"files":manifest,"oldPath":save.path,"newPath":if save.renames{&save.target}else{&save.path}}).to_string().as_bytes()).and_then(|_|record.sync_all()).map_err(|_|"Cannot finish Memory recovery manifest")?;
    let result = (|| -> Result<Value, String> {
        let mut new_log = if !save.leaves.contains_key(&changes) {
            Some(
                crate::automation_browser::create_new_file(&changes)
                    .map_err(|_| "Memory log changed before save")?,
            )
        } else {
            None
        };
        if save.renames {
            rename_held(
                &save.leaves[&save.path].file,
                save.target.file_name().unwrap(),
            )?;
        }
        for leaf in save.leaves.values_mut() {
            if let Some(next) = &leaf.next {
                write_held(&mut leaf.file, next.as_bytes())?;
            }
        }
        if let Some(leaf) = save.leaves.get_mut(&changes) {
            write_held(&mut leaf.file, log.as_bytes())?;
        } else if let Some(file) = new_log.as_mut() {
            file.write_all(log.as_bytes())
                .and_then(|_| file.sync_all())
                .map_err(|_| "Memory was saved but its change log could not finish")?;
        }
        if emit {
            crate::memchange::announce(change);
        }
        let mut result = json!({"ok":true,"id":as_id(if save.renames{&save.target}else{&save.path}),"title":save.title,"renamed":save.renames,"wasTitle":save.old_title,"relinked":save.relinked,"recoveryPath":recovery});
        if save.collision {
            result["note"] = json!(
                "Saved, but the file keeps its old name: another memory already uses the new one."
            );
        } else if save.trimmed {
            result["note"]=json!("Saved. Extra front matter beyond the app's supported limit was omitted, matching the Memory editor writer.");
        }
        Ok(result)
    })();
    result.map_err(|e|format!("{e}. Exact recovery copies: {}. Inspect the source and destination before retrying; no automatic replay occurs.",recovery.display()))
}
pub fn save(
    root: &str,
    path: &str,
    draft: &Value,
    loaded: Option<&Value>,
) -> Result<Value, String> {
    let registry = hubs_file();
    let _parents = crate::automation_browser::lock_directory(
        registry.parent().ok_or("Memory registry unavailable")?,
    )?;
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.share_mode(1).custom_flags(0x00200000);
    }
    let mut file = options
        .open(&registry)
        .map_err(|_| "Memory registry is unavailable")?;
    regular(&file)?;
    let mut bytes = Vec::new();
    (&mut file)
        .take(65537)
        .read_to_end(&mut bytes)
        .map_err(|_| "Memory registry cannot be read")?;
    if bytes.len() > 65536 {
        return Err("Memory registry exceeds the bounded save contract".into());
    }
    let hubs: Vec<String> =
        serde_json::from_slice(&bytes).map_err(|_| "Memory registry is invalid")?;
    let prepared = prepare(root, Path::new(path), draft, loaded, &hubs)?;
    publish(prepared, root, true)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn fixture() -> Option<(PathBuf, PathBuf, Value)> {
        const MARKER: &str = "SPALE_MEMORY_SAVE_FIXTURE";
        let Some(base) = std::env::var_os(MARKER).map(PathBuf::from) else {
            let base =
                std::env::temp_dir().join(format!("spalecontest-memory-save-test-{}", core::new_uuid()));
            let root = base.join("hubs");
            let profile = base.join("profile").join("spalestudio-contest");
            fs::create_dir_all(&root).unwrap();
            fs::create_dir_all(&profile).unwrap();
            let conn = rusqlite::Connection::open(profile.join("spalestudio.db")).unwrap();
            conn.execute_batch("CREATE TABLE trusted_folders(folder_path TEXT,user_id INTEGER)")
                .unwrap();
            conn.execute(
                "INSERT INTO trusted_folders VALUES(?1,0)",
                [root.to_string_lossy().as_ref()],
            )
            .unwrap();
            drop(conn);
            let thread = std::thread::current();
            let test = thread.name().unwrap();
            let output = std::process::Command::new(std::env::current_exe().unwrap())
                .args(["--exact", test, "--nocapture"])
                .env(MARKER, &base)
                .env("APPDATA", base.join("profile"))
                .output()
                .unwrap();
            assert!(
                base.starts_with(std::env::temp_dir())
                    && base
                        .file_name()
                        .unwrap()
                        .to_string_lossy()
                        .starts_with("spalecontest-memory-save-test-")
            );
            fs::remove_dir_all(base).unwrap();
            assert!(
                output.status.success(),
                "isolated fixture failed: {} {}",
                String::from_utf8_lossy(&output.stdout),
                String::from_utf8_lossy(&output.stderr)
            );
            return None;
        };
        assert!(
            base.starts_with(std::env::temp_dir())
                && base
                    .file_name()
                    .unwrap()
                    .to_string_lossy()
                    .starts_with("spalecontest-memory-save-test-")
        );
        assert_eq!(core::app_data_root(), base.join("profile"));
        let root = base.join("hubs").join(core::new_uuid());
        let dir = root.join(HUB_DIR);
        fs::create_dir_all(dir.join(META_DIR)).unwrap();
        let path = dir.join("Old.md");
        fs::write(
            &path,
            "---\ntitle: Old\ncustom: preserved\n---\n\nOriginal body\n",
        )
        .unwrap();
        fs::write(
            dir.join(INDEX_FILE),
            json!({"sections":[{"id":"mine","name":"Personal","memoryFiles":["Old.md"]}]})
                .to_string(),
        )
        .unwrap();
        let loaded = json!({"id":path,"title":"Old","body":"Original body\n"});
        Some((root, path, loaded))
    }
    fn baseline(path: &Path) -> Value {
        let raw = fs::read_to_string(path).unwrap();
        let f = split_front(&raw, path);
        json!({"id":path,"title":f.title,"body":f.body})
    }
    fn plan(
        root: &Path,
        path: &Path,
        title: &str,
        body: &str,
        loaded: Option<&Value>,
    ) -> Result<Save, String> {
        prepare(
            &root.to_string_lossy(),
            path,
            &json!({"title":title,"body":body}),
            loaded,
            &[root.to_string_lossy().into_owned()],
        )
    }
    #[test]
    fn automation_memory_save_preserves_title_sections_links_and_front_matter() {
        let Some((root, path, _)) = fixture() else {
            return;
        };
        fs::write(
            path.parent().unwrap().join("Inbound.md"),
            "---\ntitle: Inbound\n---\n\n[[Old|alias]] and [[Other]]\n",
        )
        .unwrap();
        let loaded = baseline(&path);
        let p = plan(&root, &path, "New", "New body", Some(&loaded)).unwrap();
        let result = publish(p, &root.to_string_lossy(), false).unwrap();
        assert_eq!(result["renamed"], true);
        let target = path.with_file_name("New.md");
        assert!(!path.exists());
        assert!(fs::read_to_string(&target)
            .unwrap()
            .contains("custom: preserved"));
        assert!(
            fs::read_to_string(path.parent().unwrap().join("Inbound.md"))
                .unwrap()
                .contains("[[New|alias]]")
        );
        let index = fs::read_to_string(path.parent().unwrap().join(INDEX_FILE)).unwrap();
        assert!(index.contains("New.md"));
        assert!(!index.contains("Old.md"));
        assert!(result["recoveryPath"].as_str().is_some());
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn automation_memory_save_rejects_stale_baseline_outside_hub_and_pending_publication() {
        let Some((root, path, _)) = fixture() else {
            return;
        };
        let mut loaded = baseline(&path);
        loaded["body"] = json!("stale");
        assert!(plan(&root, &path, "New", "body", Some(&loaded)).is_err());
        let old = fs::read(&path).unwrap();
        let other = std::env::temp_dir().join("outside-grant-fixture");
        assert!(prepare(
            &root.to_string_lossy(),
            &path,
            &json!({"title":"New","body":"body"}),
            None,
            &[
                root.to_string_lossy().into_owned(),
                other.to_string_lossy().into_owned()
            ]
        )
        .is_err());
        fs::write(root.join(PUBLICATION_PENDING), "pending").unwrap();
        assert!(plan(&root, &path, "Old", "body", None).is_err());
        assert_eq!(fs::read(&path).unwrap(), old);
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn automation_memory_save_holds_exact_leaf_and_refuses_new_cascade_members() {
        let Some((root, path, _)) = fixture() else {
            return;
        };
        let p = plan(&root, &path, "New", "body", None).unwrap();
        assert!(fs::write(&path, "racing overwrite").is_err());
        assert!(fs::rename(path.parent().unwrap(), root.join("moved")).is_err());
        fs::write(path.parent().unwrap().join("Concurrent.md"), "[[Old]]").unwrap();
        assert!(publish(p, &root.to_string_lossy(), false).is_err());
        assert!(fs::read_to_string(&path).unwrap().contains("Original body"));
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn automation_memory_save_title_collision_keeps_original_filename() {
        let Some((root, path, _)) = fixture() else {
            return;
        };
        let target = path.with_file_name("Taken.md");
        fs::write(&target, "untouched").unwrap();
        let changes = path
            .parent()
            .unwrap()
            .join(META_DIR)
            .join(crate::memchange::CHANGES_FILE);
        fs::write(&changes, "{\"old\":true}\n").unwrap();
        let p = plan(&root, &path, "Taken", "body", None).unwrap();
        let result = publish(p, &root.to_string_lossy(), false).unwrap();
        assert_eq!(result["renamed"], false);
        assert!(path.exists());
        assert_eq!(fs::read_to_string(target).unwrap(), "untouched");
        let recovery = Path::new(result["recoveryPath"].as_str().unwrap());
        let manifest: Value =
            serde_json::from_str(&fs::read_to_string(recovery.join("manifest.json")).unwrap())
                .unwrap();
        let original = manifest["files"]
            .as_array()
            .unwrap()
            .iter()
            .find(|f| f["path"] == json!(changes))
            .unwrap();
        assert_eq!(
            fs::read_to_string(recovery.join(original["copy"].as_str().unwrap())).unwrap(),
            "{\"old\":true}\n"
        );
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn automation_memory_save_cascades_to_other_scoped_hubs() {
        let Some((root, path, _)) = fixture() else {
            return;
        };
        let other = root.parent().unwrap().join(core::new_uuid());
        let dir = other.join(HUB_DIR);
        fs::create_dir_all(&dir).unwrap();
        let inbound = dir.join("Inbound.md");
        fs::write(&inbound, "---\ntitle: Other\n---\n\n[[Old|alias]]\n").unwrap();
        let granted = root.parent().unwrap().to_string_lossy().into_owned();
        let p = prepare(
            &granted,
            &path,
            &json!({"title":"New","body":"body"}),
            None,
            &[
                root.to_string_lossy().into_owned(),
                other.to_string_lossy().into_owned(),
            ],
        )
        .unwrap();
        let result = publish(p, &granted, false).unwrap();
        assert_eq!(result["relinked"].as_array().unwrap().len(), 1);
        assert!(fs::read_to_string(inbound)
            .unwrap()
            .contains("[[New|alias]]"));
        fs::remove_dir_all(root).unwrap();
        fs::remove_dir_all(other).unwrap();
    }
    #[test]
    fn automation_memory_save_rejects_hardlinked_leaf_and_foreign_keys() {
        let Some((root, path, _)) = fixture() else {
            return;
        };
        let link = path.with_file_name("Link.md");
        fs::hard_link(&path, &link).unwrap();
        assert!(plan(&root, &path, "Old", "body", None).is_err());
        fs::remove_file(link).unwrap();
        assert!(prepare(
            &root.to_string_lossy(),
            &path,
            &json!({"title":"Old","body":"body","path":"elsewhere"}),
            None,
            &[root.to_string_lossy().into_owned()]
        )
        .is_err());
        fs::remove_dir_all(root).unwrap();
    }
}
