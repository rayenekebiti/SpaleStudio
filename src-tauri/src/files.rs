use crate::core;
use std::path::{Path, PathBuf};

fn ms_of(t: std::io::Result<std::time::SystemTime>) -> i64 {
    t.ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn refused(what: &str) -> serde_json::Value {
    serde_json::json!({ "success": false, "error": format!("{what} is not inside a folder you have trusted.") })
}


pub fn stat(path: &str) -> serde_json::Value {
    if !core::is_inside_trusted(path) {
        return serde_json::json!({
            "exists": false, "isDirectory": false, "isFile": false,
            "size": 0, "modifiedAt": 0, "createdAt": 0, "isReadOnly": true
        });
    }
    match std::fs::metadata(path) {
        Ok(m) => serde_json::json!({
            "exists": true,
            "isDirectory": m.is_dir(),
            "isFile": m.is_file(),
            "size": m.len(),
            "modifiedAt": ms_of(m.modified()),
            "createdAt": ms_of(m.created()),
            "isReadOnly": m.permissions().readonly(),
        }),
        Err(_) => serde_json::json!({
            "exists": false, "isDirectory": false, "isFile": false,
            "size": 0, "modifiedAt": 0, "createdAt": 0, "isReadOnly": false
        }),
    }
}

pub fn write_file(path: &str, content: &str) -> serde_json::Value {
    if !core::is_inside_trusted(path) {
        return serde_json::json!({ "success": false, "path": path,
            "error": "That file is not inside a folder you have trusted." });
    }
    let target = Path::new(path);
    let tmp = target.with_extension(format!(
        "{}.saving",
        target.extension().map(|e| e.to_string_lossy().to_string()).unwrap_or_default()
    ));
    if let Err(e) = std::fs::write(&tmp, content) {
        return serde_json::json!({ "success": false, "path": path, "error": e.to_string() });
    }
    match std::fs::rename(&tmp, target) {
        Ok(()) => serde_json::json!({ "success": true, "path": path }),
        Err(e) => {
            let _ = std::fs::remove_file(&tmp);
            serde_json::json!({ "success": false, "path": path, "error": e.to_string() })
        }
    }
}

pub fn write_file_base64(path: &str, data: &str) -> serde_json::Value {
    use base64::Engine;
    if !core::is_inside_trusted(path) {
        return serde_json::json!({ "success": false, "path": path,
            "error": "That file is not inside a folder you have trusted." });
    }
    let bytes = match base64::engine::general_purpose::STANDARD.decode(data.trim()) {
        Ok(b) => b,
        Err(e) => return serde_json::json!({ "success": false, "path": path, "error": format!("not base64: {e}") }),
    };
    let target = Path::new(path);
    if let Some(parent) = target.parent() {
        if let Err(e) = std::fs::create_dir_all(parent) {
            return serde_json::json!({ "success": false, "path": path, "error": e.to_string() });
        }
    }
    let tmp = target.with_extension(format!(
        "{}.saving",
        target.extension().map(|e| e.to_string_lossy().to_string()).unwrap_or_default()
    ));
    if let Err(e) = std::fs::write(&tmp, &bytes) {
        return serde_json::json!({ "success": false, "path": path, "error": e.to_string() });
    }
    match std::fs::rename(&tmp, target) {
        Ok(()) => serde_json::json!({ "success": true, "path": path, "bytes": bytes.len() }),
        Err(e) => {
            let _ = std::fs::remove_file(&tmp);
            serde_json::json!({ "success": false, "path": path, "error": e.to_string() })
        }
    }
}

fn unique_in(dir: &Path, name: &str) -> PathBuf {
    let base = Path::new(name);
    let stem = base.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
    let ext = base.extension().map(|e| format!(".{}", e.to_string_lossy())).unwrap_or_default();
    let mut candidate = dir.join(name);
    let mut n = 1;
    while candidate.exists() {
        candidate = dir.join(format!("{stem} ({n}){ext}"));
        n += 1;
    }
    candidate
}

fn plain_name(name: &str) -> bool {
    !name.is_empty()
        && !name.contains('/')
        && !name.contains('\\')
        && name != "."
        && name != ".."
        && !name.contains('\0')
}

pub fn create_file(dir: &str, name: &str) -> serde_json::Value {
    if !core::is_inside_trusted(dir) {
        return refused("That folder");
    }
    if !plain_name(name) {
        return serde_json::json!({ "success": false, "error": "That is a path, not a name." });
    }
    let p = unique_in(Path::new(dir), name);
    match std::fs::write(&p, "") {
        Ok(()) => serde_json::json!({ "success": true, "path": p.to_string_lossy() }),
        Err(e) => serde_json::json!({ "success": false, "error": e.to_string() }),
    }
}

pub fn create_folder(dir: &str, name: &str) -> serde_json::Value {
    if !core::is_inside_trusted(dir) {
        return refused("That folder");
    }
    if !plain_name(name) {
        return serde_json::json!({ "success": false, "error": "That is a path, not a name." });
    }
    let p = unique_in(Path::new(dir), name);
    match std::fs::create_dir(&p) {
        Ok(()) => serde_json::json!({ "success": true, "path": p.to_string_lossy() }),
        Err(e) => serde_json::json!({ "success": false, "error": e.to_string() }),
    }
}

pub fn create_folder_anywhere(dir: &str, name: &str) -> serde_json::Value {
    if dir.is_empty() || dir.contains('\0') {
        return serde_json::json!({ "success": false, "error": "No folder to make it in." });
    }
    if !plain_name(name) {
        return serde_json::json!({ "success": false, "error": "That is a path, not a name." });
    }
    let parent = Path::new(dir);
    if !parent.is_dir() {
        return serde_json::json!({ "success": false, "error": "That folder does not exist." });
    }
    let resolved = core::real_resolve_public(dir);
    let user_data = core::real_resolve_public(&core::user_data_path().to_string_lossy());
    if core::contains_public(&user_data, &resolved) {
        return refused("That folder");
    }
    let p = parent.join(name);
    if p.exists() {
        return serde_json::json!({ "success": false, "error": "Something with that name is already here." });
    }
    match std::fs::create_dir(&p) {
        Ok(()) => serde_json::json!({ "success": true, "path": p.to_string_lossy() }),
        Err(e) => serde_json::json!({ "success": false, "error": e.to_string() }),
    }
}

pub fn rename(old: &str, new_name: &str) -> serde_json::Value {
    if !core::is_inside_trusted(old) {
        return refused("That file");
    }
    if !plain_name(new_name) {
        return serde_json::json!({ "success": false, "error": "That is a path, not a name." });
    }
    let src = Path::new(old);
    let Some(parent) = src.parent() else {
        return serde_json::json!({ "success": false, "error": "That path has no parent." });
    };
    let dst = parent.join(new_name);
    if dst.exists() {
        return serde_json::json!({ "success": false, "error": "Something with that name is already here." });
    }
    match std::fs::rename(src, &dst) {
        Ok(()) => serde_json::json!({ "success": true, "path": dst.to_string_lossy() }),
        Err(e) => serde_json::json!({ "success": false, "error": e.to_string() }),
    }
}

pub fn duplicate(path: &str) -> serde_json::Value {
    if !core::is_inside_trusted(path) {
        return refused("That file");
    }
    let src = Path::new(path);
    let Some(parent) = src.parent() else {
        return serde_json::json!({ "success": false, "error": "That path has no parent." });
    };
    let name = src.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
    let dst = unique_in(parent, &name);
    let r = if src.is_dir() { copy_dir(src, &dst) } else { std::fs::copy(src, &dst).map(|_| ()) };
    match r {
        Ok(()) => serde_json::json!({ "success": true, "path": dst.to_string_lossy() }),
        Err(e) => serde_json::json!({ "success": false, "error": e.to_string() }),
    }
}

fn copy_dir(src: &Path, dst: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(dst)?;
    for entry in std::fs::read_dir(src)? {
        let entry = entry?;
        let to = dst.join(entry.file_name());
        if entry.file_type()?.is_dir() {
            copy_dir(&entry.path(), &to)?;
        } else {
            std::fs::copy(entry.path(), to)?;
        }
    }
    Ok(())
}

pub fn delete(path: &str) -> serde_json::Value {
    if !core::is_inside_trusted(path) {
        return refused("That file");
    }
    if !Path::new(path).exists() {
        return serde_json::json!({ "success": false, "error": "It is not there any more." });
    }
    match recycle(path) {
        Ok(()) => serde_json::json!({ "success": true, "path": path }),
        Err(e) => serde_json::json!({ "success": false, "error": e }),
    }
}

#[cfg(windows)]
fn recycle(path: &str) -> Result<(), String> {
    use windows::core::PCWSTR;
    use windows::Win32::UI::Shell::{
        SHFileOperationW, FOF_ALLOWUNDO, FOF_NOCONFIRMATION, FOF_SILENT, FO_DELETE,
        SHFILEOPSTRUCTW,
    };

    let mut from: Vec<u16> = path.encode_utf16().collect();
    from.push(0);
    from.push(0);

    let mut op = SHFILEOPSTRUCTW {
        wFunc: FO_DELETE as u32,
        pFrom: PCWSTR(from.as_ptr()),
        fFlags: (FOF_ALLOWUNDO | FOF_NOCONFIRMATION | FOF_SILENT).0 as u16,
        ..Default::default()
    };
    let code = unsafe { SHFileOperationW(&mut op) };
    if code == 0 && !op.fAnyOperationsAborted.as_bool() {
        Ok(())
    } else {
        Err(format!("the shell refused to delete it (code {code})"))
    }
}

#[cfg(not(windows))]
fn recycle(path: &str) -> Result<(), String> {
    let p = Path::new(path);
    let r = if p.is_dir() { std::fs::remove_dir_all(p) } else { std::fs::remove_file(p) };
    r.map_err(|e| e.to_string())
}

pub fn parent_of(path: &str) -> serde_json::Value {
    serde_json::json!(Path::new(path)
        .parent()
        .map(|p| p.to_string_lossy().to_string())
        .unwrap_or_default())
}


fn same_path(a: &Path, b: &Path) -> bool {
    let n = |p: &Path| p.to_string_lossy().replace('/', "\\").trim_end_matches('\\').to_lowercase();
    n(a) == n(b)
}

fn is_within(outer: &Path, inner: &Path) -> bool {
    let n = |p: &Path| p.to_string_lossy().replace('/', "\\").trim_end_matches('\\').to_lowercase();
    let o = n(outer);
    let i = n(inner);
    i == o || i.starts_with(&format!("{o}\\"))
}

pub fn move_into(src: &str, dest_dir: &str) -> serde_json::Value {
    if !core::is_inside_trusted(src) {
        return refused("That file");
    }
    if !core::is_inside_trusted(dest_dir) {
        return refused("That folder");
    }
    let from = Path::new(src);
    let dir = Path::new(dest_dir);
    if !dir.is_dir() {
        return serde_json::json!({ "success": false, "error": "The target is not a folder." });
    }
    let Some(name) = from.file_name() else {
        return serde_json::json!({ "success": false, "error": "That path has no name." });
    };
    if from.parent().map(|p| same_path(p, dir)).unwrap_or(false) {
        return serde_json::json!({ "success": true, "path": src, "unchanged": true });
    }
    if from.is_dir() && is_within(from, dir) {
        return serde_json::json!({ "success": false, "error": "A folder cannot be moved into itself." });
    }
    let to = dir.join(name);
    if to.exists() {
        return serde_json::json!({ "success": false,
            "error": format!("Something called {} is already there.", name.to_string_lossy()) });
    }
    let r = std::fs::rename(from, &to).or_else(|_| {
        let copied = if from.is_dir() { copy_dir(from, &to) } else { std::fs::copy(from, &to).map(|_| ()) };
        copied.and_then(|_| if from.is_dir() { std::fs::remove_dir_all(from) } else { std::fs::remove_file(from) })
    });
    match r {
        Ok(()) => serde_json::json!({ "success": true, "path": to.to_string_lossy() }),
        Err(e) => serde_json::json!({ "success": false, "error": e.to_string() }),
    }
}

pub fn copy_into(src: &str, dest_dir: &str) -> serde_json::Value {
    if !core::is_inside_trusted(dest_dir) {
        return refused("That folder");
    }
    if !core::is_inside_trusted(src) {
        return refused("That file");
    }
    let from = Path::new(src);
    let dir = Path::new(dest_dir);
    if !dir.is_dir() {
        return serde_json::json!({ "success": false, "error": "The target is not a folder." });
    }
    if !from.exists() {
        return serde_json::json!({ "success": false, "error": "It is not there any more." });
    }
    let Some(name) = from.file_name() else {
        return serde_json::json!({ "success": false, "error": "That path has no name." });
    };
    if from.is_dir() && is_within(from, dir) {
        return serde_json::json!({ "success": false, "error": "A folder cannot be copied into itself." });
    }
    let to = unique_in(dir, &name.to_string_lossy());
    let r = if from.is_dir() { copy_dir(from, &to) } else { std::fs::copy(from, &to).map(|_| ()) };
    match r {
        Ok(()) => serde_json::json!({ "success": true, "path": to.to_string_lossy() }),
        Err(e) => serde_json::json!({ "success": false, "error": e.to_string() }),
    }
}


struct Import {
    tmp: PathBuf,
    dest: PathBuf,
}

fn imports() -> &'static std::sync::Mutex<std::collections::HashMap<String, Import>> {
    static I: std::sync::OnceLock<std::sync::Mutex<std::collections::HashMap<String, Import>>> =
        std::sync::OnceLock::new();
    I.get_or_init(|| std::sync::Mutex::new(std::collections::HashMap::new()))
}

static NEXT_IMPORT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);

pub fn import_begin(dest_dir: &str, name: &str) -> serde_json::Value {
    if !core::is_inside_trusted(dest_dir) {
        return refused("That folder");
    }
    if !plain_name(name) {
        return serde_json::json!({ "success": false, "error": "That is a path, not a name." });
    }
    let dir = Path::new(dest_dir);
    if !dir.is_dir() {
        return serde_json::json!({ "success": false, "error": "The target is not a folder." });
    }
    let dest = unique_in(dir, name);
    let tmp = dir.join(format!(
        ".{}.importing",
        dest.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default()
    ));
    if let Err(e) = std::fs::write(&tmp, b"") {
        return serde_json::json!({ "success": false, "error": e.to_string() });
    }
    let token = format!("import-{}", NEXT_IMPORT.fetch_add(1, std::sync::atomic::Ordering::Relaxed));
    imports().lock().unwrap().insert(token.clone(), Import { tmp, dest: dest.clone() });
    serde_json::json!({ "success": true, "token": token, "path": dest.to_string_lossy() })
}

pub fn import_chunk(token: &str, base64_chunk: &str) -> serde_json::Value {
    use base64::Engine;
    use std::io::Write;
    let tmp = match imports().lock().unwrap().get(token) {
        Some(i) => i.tmp.clone(),
        None => return serde_json::json!({ "success": false, "error": "No such import." }),
    };
    let bytes = match base64::engine::general_purpose::STANDARD.decode(base64_chunk) {
        Ok(b) => b,
        Err(e) => return serde_json::json!({ "success": false, "error": format!("bad chunk: {e}") }),
    };
    let r = std::fs::OpenOptions::new()
        .append(true)
        .open(&tmp)
        .and_then(|mut f| f.write_all(&bytes));
    match r {
        Ok(()) => serde_json::json!({ "success": true }),
        Err(e) => serde_json::json!({ "success": false, "error": e.to_string() }),
    }
}

pub fn import_end(token: &str, cancel: bool) -> serde_json::Value {
    let Some(imp) = imports().lock().unwrap().remove(token) else {
        return serde_json::json!({ "success": false, "error": "No such import." });
    };
    if cancel {
        let _ = std::fs::remove_file(&imp.tmp);
        return serde_json::json!({ "success": true, "cancelled": true });
    }
    if imp.dest.exists() {
        let _ = std::fs::remove_file(&imp.tmp);
        return serde_json::json!({ "success": false, "error": "Something with that name appeared meanwhile." });
    }
    match std::fs::rename(&imp.tmp, &imp.dest) {
        Ok(()) => serde_json::json!({ "success": true, "path": imp.dest.to_string_lossy() }),
        Err(e) => {
            let _ = std::fs::remove_file(&imp.tmp);
            serde_json::json!({ "success": false, "error": e.to_string() })
        }
    }
}

pub fn search(root: &str, query: &str) -> serde_json::Value {
    if !core::is_inside_trusted(root) || query.trim().is_empty() {
        return serde_json::json!([]);
    }
    const MAX_HITS: usize = 300;
    const MAX_DEPTH: usize = 12;
    const SKIP: [&str; 6] = ["node_modules", ".git", "target", "dist", "build", ".venv"];

    let needle = query.to_lowercase();
    let mut out = Vec::new();
    let mut stack = vec![(PathBuf::from(root), 0usize)];
    while let Some((dir, depth)) = stack.pop() {
        if out.len() >= MAX_HITS || depth > MAX_DEPTH {
            continue;
        }
        let Ok(rd) = std::fs::read_dir(&dir) else { continue };
        for entry in rd.filter_map(Result::ok) {
            let name = entry.file_name().to_string_lossy().to_string();
            let p = entry.path();
            let is_dir = entry.file_type().map(|t| t.is_dir()).unwrap_or(false);
            if is_dir && SKIP.contains(&name.as_str()) {
                continue;
            }
            if name.to_lowercase().contains(&needle) && out.len() < MAX_HITS {
                let m = entry.metadata().ok();
                out.push(serde_json::json!({
                    "name": name,
                    "path": p.to_string_lossy(),
                    "isDirectory": is_dir,
                    "isFile": !is_dir,
                    "size": m.as_ref().map(|m| m.len()).unwrap_or(0),
                    "modifiedAt": m.as_ref().map(|m| ms_of(m.modified())).unwrap_or(0),
                    "createdAt": m.as_ref().map(|m| ms_of(m.created())).unwrap_or(0),
                    "extension": p.extension().map(|e| format!(".{}", e.to_string_lossy())).unwrap_or_default(),
                    "isHidden": name.starts_with('.'),
                    "isSymlink": false,
                }));
            }
            if is_dir {
                stack.push((p, depth + 1));
            }
        }
    }
    serde_json::Value::Array(out)
}


fn draft_path(file: &str) -> PathBuf {
    use sha2::{Digest, Sha256};
    let key: String = Sha256::digest(file.to_lowercase().as_bytes())
        .iter()
        .take(16)
        .map(|b| format!("{b:02x}"))
        .collect();
    core::user_data_path().join("drafts").join(format!("{key}.json"))
}

pub fn save_draft(file: &str, content: &str, base_modified_at: Option<i64>) -> serde_json::Value {
    let p = draft_path(file);
    if let Some(dir) = p.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    let body = serde_json::json!({
        "path": file,
        "content": content,
        "baseModifiedAt": base_modified_at,
        "savedAt": core::now_ms(),
    });
    serde_json::json!(std::fs::write(&p, body.to_string()).is_ok())
}

pub fn load_draft(file: &str) -> serde_json::Value {
    std::fs::read_to_string(draft_path(file))
        .ok()
        .and_then(|t| serde_json::from_str::<serde_json::Value>(&t).ok())
        .unwrap_or(serde_json::Value::Null)
}

pub fn drop_draft(file: &str) -> serde_json::Value {
    let _ = std::fs::remove_file(draft_path(file));
    serde_json::Value::Null
}


pub fn archive_list(archive: &str) -> serde_json::Value {
    if !core::is_inside_trusted(archive) {
        return serde_json::json!([]);
    }
    let Ok(file) = std::fs::File::open(archive) else {
        return serde_json::json!([]);
    };
    let Ok(mut zip) = zip::ZipArchive::new(file) else {
        return serde_json::json!([]);
    };
    let mut out = Vec::new();
    for i in 0..zip.len() {
        if let Ok(e) = zip.by_index(i) {
            out.push(serde_json::json!({
                "path": e.name(),
                "size": e.size(),
                "isDirectory": e.is_dir(),
            }));
        }
    }
    serde_json::Value::Array(out)
}

fn safe_join(dest: &Path, entry: &str) -> Option<PathBuf> {
    let mut out = dest.to_path_buf();
    for part in entry.split(['/', '\\']) {
        match part {
            "" | "." => {}
            ".." => return None,
            p => {
                if p.contains(':') {
                    return None;
                }
                out.push(p);
            }
        }
    }
    Some(out)
}

pub fn archive_extract(archive: &str, dest: &str, only: Option<&str>) -> serde_json::Value {
    if !core::is_inside_trusted(archive) || !core::is_inside_trusted(dest) {
        return serde_json::json!({ "success": false,
            "error": "The archive or the destination is not inside a folder you have trusted." });
    }
    let Ok(file) = std::fs::File::open(archive) else {
        return serde_json::json!({ "success": false, "error": "Could not open the archive." });
    };
    let Ok(mut zip) = zip::ZipArchive::new(file) else {
        return serde_json::json!({ "success": false, "error": "That is not a readable zip." });
    };
    let dest_path = Path::new(dest);
    let mut written = 0usize;
    for i in 0..zip.len() {
        let Ok(mut e) = zip.by_index(i) else { continue };
        let name = e.name().to_string();
        if let Some(want) = only {
            if name != want {
                continue;
            }
        }
        let Some(target) = safe_join(dest_path, &name) else {
            return serde_json::json!({ "success": false,
                "error": format!("The archive tries to write outside the destination: {name}") });
        };
        if e.is_dir() {
            let _ = std::fs::create_dir_all(&target);
            continue;
        }
        if let Some(parent) = target.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        match std::fs::File::create(&target) {
            Ok(mut f) => {
                if std::io::copy(&mut e, &mut f).is_ok() {
                    written += 1;
                }
            }
            Err(err) => return serde_json::json!({ "success": false, "error": err.to_string() }),
        }
    }
    serde_json::json!({ "success": true, "files": written })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn write_file_base64_keeps_bytes_and_refuses_bad_input() {
        use base64::Engine;
        let dir = std::env::temp_dir().join(format!("spale-files-{}", core::new_uuid()));
        std::fs::create_dir_all(&dir).unwrap();
        let _ = crate::schema::ensure_app_database();
        assert_eq!(crate::trust::write(&dir.to_string_lossy(), "trusted", &serde_json::json!([]))["ok"], true);
        let target = dir.join(".spale").join(".tmp-knowledge").join("pasted.bin");
        let bytes: Vec<u8> = vec![0, 255, 1, 2, 137, 80, 78, 71];
        let encoded = base64::engine::general_purpose::STANDARD.encode(&bytes);
        let r = write_file_base64(&target.to_string_lossy(), &encoded);
        assert_eq!(r["success"], true, "{r}");
        assert_eq!(std::fs::read(&target).unwrap(), bytes, "the bytes come back exactly");
        assert_eq!(r["bytes"], bytes.len());

        let bad = write_file_base64(&target.to_string_lossy(), "not base64 at all!!");
        assert_eq!(bad["success"], false);
        assert_eq!(std::fs::read(&target).unwrap(), bytes, "a refused write leaves the file alone");

        let elsewhere_dir = std::env::temp_dir().join(format!("spale-files-outside-{}", core::new_uuid()));
        let elsewhere = elsewhere_dir.join("x.bin");
        let written = write_file_base64(&elsewhere.to_string_lossy(), &encoded);
        assert_eq!(written["success"], true, "no folder needs trust: {written}");
        assert_eq!(std::fs::read(&elsewhere).unwrap(), bytes);
        let _ = std::fs::remove_dir_all(&elsewhere_dir);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
