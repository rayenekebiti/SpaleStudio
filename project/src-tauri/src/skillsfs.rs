use serde_json::{json, Value};
use std::path::{Path, PathBuf};

const EXT: &str = ".spaleskills";
const MAX_SKILL_BYTES: usize = 512 * 1024;
const MAX_SKILL_FILES: usize = 500;

fn home() -> PathBuf {
    PathBuf::from(std::env::var("USERPROFILE").unwrap_or_default())
}

pub fn skills_dir() -> PathBuf {
    home().join(".spalecontest").join("skills")
}

pub fn slug_ok(slug: &str) -> bool {
    let b = slug.as_bytes();
    if b.is_empty() || b.len() > 64 {
        return false;
    }
    if !(b[0].is_ascii_lowercase() || b[0].is_ascii_digit()) {
        return false;
    }
    b.iter().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || *c == b'-')
}

pub fn read_name_ok(name: &str) -> bool {
    if name.is_empty() || name.len() > 128 {
        return false;
    }
    if name.starts_with('.') {
        return false;
    }
    !name
        .chars()
        .any(|c| c == '/' || c == '\\' || c == ':' || c == '\0' || c.is_control())
}

fn skill_path(slug: &str) -> Option<PathBuf> {
    if !slug_ok(slug) {
        return None;
    }
    Some(skills_dir().join(format!("{slug}{EXT}")))
}


fn digest(bytes: &[u8]) -> String {
    use sha2::{Digest, Sha256};
    Sha256::digest(bytes).iter().map(|b| format!("{b:02x}")).collect()
}
fn hash_ok(s: &str) -> bool { s.len() == 64 && s.bytes().all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c)) }
fn bounded_read(path: &std::path::Path, limit: usize) -> Option<Vec<u8>> {
    use std::io::Read;
    let f = std::fs::File::open(path).ok()?;
    if !f.metadata().ok()?.is_file() { return None; }
    let mut out = Vec::new(); f.take(limit as u64 + 1).read_to_end(&mut out).ok()?;
    (out.len() <= limit).then_some(out)
}
fn body_digest(bytes: &[u8]) -> String {
    let text = String::from_utf8_lossy(bytes).replace("\r\n", "\n");
    let text = text.trim_start_matches('\u{feff}');
    let body = text.strip_prefix("---\n").and_then(|s| s.split_once("\n---\n").map(|(_, b)| b)).unwrap_or(text);
    digest(body.trim().as_bytes())
}
fn file_facts(file: &std::path::Path, id: &str) -> Value {
    let Some(bytes) = bounded_read(file, MAX_SKILL_BYTES) else { return json!({}); };
    let sha = digest(&bytes);
    let stamp = file.parent().and_then(|p| bounded_read(&p.join(".spale-addon.json"), 64 * 1024))
        .and_then(|b| serde_json::from_slice::<Value>(&b).ok());
    let version = stamp.as_ref().filter(|s| s["id"].as_str() == Some(id))
        .filter(|s| s["files"].as_array().is_some_and(|fs| fs.iter().any(|f| f["path"] == "SKILL.md" && f["sha256"].as_str() == Some(sha.as_str()))))
        .and_then(|s| s["version"].as_str()).map(str::to_owned);
    json!({"sha256":sha,"bodySha256":body_digest(&bytes),"bytes":bytes.len(),"version":version,
        "uninstallable":file.file_name().is_some_and(|n|n=="SKILL.md") && managed_skill_hash(file,id,&sha)})
}
fn managed_skill_hash(file: &std::path::Path, id: &str, sha: &str) -> bool {
    if !hash_ok(sha) { return false; }
    let manifest=file.parent().map(|p|p.join(".spale-addon.json"));
    if let Some(path)=manifest.filter(|p|no_reparse(p)) {
        if bounded_read(&path,64*1024).and_then(|b|serde_json::from_slice::<Value>(&b).ok()).is_some_and(|v|
            v["id"].as_str()==Some(id) && v["files"].as_array().is_some_and(|files|
                files.iter().any(|f|f["path"]=="SKILL.md" && f["sha256"].as_str()==Some(sha)))) { return true; }
    }
    false
}
fn selected_skill(req: &Value, user: &std::path::Path, trusted: impl Fn(&str) -> bool) -> Result<PathBuf, &'static str> {
    let name = req["name"].as_str().filter(|s| if req["action"]=="read" {read_name_ok(s)} else {slug_ok(s)}).ok_or("Invalid skill name.")?;
    let scope = req["scope"].as_str().unwrap_or(""); let program = req["program"].as_str().unwrap_or("");
    let root = match (scope, program) {
        ("user", "spalestudio") => user.join(".spalecontest/skills"),
        ("user", "claude") => user.join(".claude/skills"),
        ("project", "claude" | "agents") => {
            let p = req["project"].as_str().filter(|s| !s.is_empty() && trusted(s)).ok_or("Open and trust this project first.")?;
            PathBuf::from(p).join(if program == "claude" { ".claude/skills" } else { ".agents/skills" })
        }
        _ => return Err("Unsupported skill scope."),
    };
    Ok(if program == "spalestudio" {root.join(format!("{name}{EXT}"))} else {root.join(name).join("SKILL.md")})
}
fn no_reparse(path: &std::path::Path) -> bool {
    path.ancestors().all(|p| std::fs::symlink_metadata(p).is_ok_and(|m| {
        #[cfg(windows)] { use std::os::windows::fs::MetadataExt; !m.file_type().is_symlink() && m.file_attributes() & 0x400 == 0 }
        #[cfg(not(windows))] { !m.file_type().is_symlink() }
    }))
}
fn locked_file(path: &std::path::Path, write: bool) -> Result<(std::fs::File, Vec<std::fs::File>), String> {
    locked_file_access(path,write,false)
}
fn locked_file_access(path: &std::path::Path, write: bool, remove: bool) -> Result<(std::fs::File, Vec<std::fs::File>), String> {
    if !no_reparse(path) { return Err("A skill path is missing or links outside its folder. Refresh and review it again.".into()); }
    let mut parents = Vec::new();
    #[cfg(windows)] {
        use std::os::windows::fs::OpenOptionsExt;
        for parent in path.ancestors().skip(1) {
            let dir = std::fs::OpenOptions::new().read(true).share_mode(1).custom_flags(0x02000000 | 0x00200000).open(parent).map_err(|e| e.to_string())?;
            if !no_reparse(parent) { return Err("Linked skill folders cannot be updated here.".into()); }
            parents.push(dir);
        }
    }
    let mut opts = std::fs::OpenOptions::new(); opts.read(true).write(write);
    #[cfg(windows)] { use std::os::windows::fs::OpenOptionsExt; opts.share_mode(0).custom_flags(0x00200000);
        if remove { opts.access_mode(0x80000000 | 0x00010000); }
    }
    #[cfg(not(windows))] let _ = remove;
    let file = opts.open(path).map_err(|e| e.to_string())?;
    if !file.metadata().map_err(|e|e.to_string())?.is_file() || !no_reparse(path) { return Err("That is not a regular skill file.".into()); }
    #[cfg(windows)] {
        use std::os::windows::io::AsRawHandle;
        use windows::Win32::Storage::FileSystem::{GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION};
        let mut info=BY_HANDLE_FILE_INFORMATION::default();
        if unsafe {GetFileInformationByHandle(windows::Win32::Foundation::HANDLE(file.as_raw_handle()), &mut info)}.is_err() || info.nNumberOfLinks != 1 {
            return Err("Hard-linked skill files cannot be changed here.".into());
        }
    }
    Ok((file, parents))
}
fn update_selected(path: &std::path::Path, expected: &str, content: &str, reviewed: bool) -> Value {
    update_selected_checked(path,expected,content,reviewed,false)
}
fn update_selected_checked(path: &std::path::Path, expected: &str, content: &str, reviewed: bool, private_only:bool) -> Value {
    use std::io::{Read,Seek,SeekFrom,Write};
    if !reviewed { return fail("Review the replacement before applying it."); }
    if !hash_ok(expected) || content.is_empty() || content.len() > MAX_SKILL_BYTES { return fail("Invalid skill update."); }
    let (mut file, _parents) = match locked_file(path, true) { Ok(v)=>v, Err(e)=>return fail(&e) };
    let mut old=Vec::new(); if (&mut file).take(MAX_SKILL_BYTES as u64+1).read_to_end(&mut old).is_err() || old.len()>MAX_SKILL_BYTES { return fail("Could not read this skill."); }
    if digest(&old) != expected { return fail("This copy changed after review. Refresh and review it again."); }
    if private_only {
        let Ok(old)=std::str::from_utf8(&old) else{return fail("This private skill is not UTF-8.");};
        if let Err(error)=private_source_neutral(old).and_then(|_|private_source_neutral(content)){return fail(&error);}
    }
    let backup = path.with_file_name(format!(".spale-skill-backup-{}", crate::core::new_uuid()));
    let backup_result=if private_only {
        crate::addons_hooks::automation::create_stage_preserving_acl(&backup,std::str::from_utf8(&old).unwrap(),Some(&file)).map(|_|()).map_err(|_|())
    }else{std::fs::OpenOptions::new().write(true).create_new(true).open(&backup).and_then(|mut f| {f.write_all(&old)?;f.sync_all()}).map_err(|_|())};
    if backup_result.is_err() { return fail("Could not save a recovery copy; nothing was changed."); }
    let written=file.seek(SeekFrom::Start(0)).and_then(|_| file.write_all(content.as_bytes())).and_then(|_|file.set_len(content.len() as u64)).and_then(|_|file.sync_all());
    if let Err(e)=written { return fail(&format!("Could not finish this update; the previous bytes are saved beside the skill. {e}")); }
    json!({"success":true,"path":path.to_string_lossy(),"sha256":digest(content.as_bytes()),"backup":backup.to_string_lossy()})
}
fn uninstall_selected(path: &std::path::Path, name: &str, expected: &str) -> Value {
    use std::io::Read;
    if path.file_name().is_none_or(|name|name!="SKILL.md") || !hash_ok(expected) { return fail("Select a verified CLI skill copy first."); }
    let (mut file,_parents)=match locked_file_access(path,false,true) {Ok(v)=>v,Err(e)=>return fail(&e)};
    let mut bytes=Vec::new();
    if (&mut file).take(MAX_SKILL_BYTES as u64+1).read_to_end(&mut bytes).is_err() || bytes.len()>MAX_SKILL_BYTES { return fail("Could not read this skill; it was kept."); }
    let sha=digest(&bytes);
    if sha!=expected { return fail("This copy changed after selection. Refresh and review it again."); }
    if !managed_skill_hash(path,name,&sha) { return fail("This skill is modified or unmanaged. Review it first; the file was kept."); }
    #[cfg(windows)] {
        use std::os::windows::io::AsRawHandle;
        use windows::Win32::Storage::FileSystem::{SetFileInformationByHandle,FileDispositionInfo,FILE_DISPOSITION_INFO};
        let disposition=FILE_DISPOSITION_INFO { DeleteFile: true.into() };
        if unsafe {SetFileInformationByHandle(windows::Win32::Foundation::HANDLE(file.as_raw_handle()),FileDispositionInfo,
            &disposition as *const _ as *const std::ffi::c_void,std::mem::size_of_val(&disposition) as u32)}.is_err() {
            return fail("Could not uninstall this copy; the file was kept.");
        }
        drop(file);
    }
    #[cfg(not(windows))] { drop(file); return fail("Safe skill removal is not supported by this build."); }
    if !matches!(path.try_exists(),Ok(false)) { return fail("The copy's removal could not be verified. Refresh to check it."); }
    json!({"success":true})
}
pub fn installed_operation(req: &Value) -> Value {
    let action=req["action"].as_str().unwrap_or("");
    let path=match selected_skill(req,&home(),crate::core::is_inside_trusted) {Ok(p)=>p,Err(e)=>return fail(e)};
    if action == "read" { return read_selected_source(&path); }
    if action == "uninstall" {
        if req["program"]=="spalestudio" { return fail("The private library is kept. Select a CLI copy to uninstall."); }
        let out=uninstall_selected(&path,req["name"].as_str().unwrap_or(""),req["expectedSha256"].as_str().unwrap_or(""));
        if out["success"]==true && req["scope"]=="project" { publish_project_claude_skills(std::path::Path::new(req["project"].as_str().unwrap())); }
        return out;
    }
    if action != "write" { return fail("Unknown skill operation."); }
    let out=update_selected(&path,req["expectedSha256"].as_str().unwrap_or(""),req["content"].as_str().unwrap_or(""),req["reviewed"].as_bool()==Some(true));
    if out["success"]==true && req["scope"]=="project" { publish_project_claude_skills(std::path::Path::new(req["project"].as_str().unwrap())); }
    out
}

pub(crate) fn read_selected_source(path:&std::path::Path)->Value {
    use std::io::Read;
    let (file,_parents)=match locked_file(path,false) {Ok(v)=>v,Err(e)=>return fail(&e)};
    let mut bytes=Vec::new(); if file.take(MAX_SKILL_BYTES as u64+1).read_to_end(&mut bytes).is_err() || bytes.len()>MAX_SKILL_BYTES { return fail("Could not read this skill."); }
    let sha=digest(&bytes);let Ok(content)=String::from_utf8(bytes) else{return fail("This skill is not UTF-8.");};
    json!({"success":true,"content":content,"sha256":sha})
}

fn fail(msg: &str) -> Value {
    json!({ "success": false, "error": msg })
}

fn done(path: &PathBuf) -> Value {
    json!({ "success": true, "path": path.to_string_lossy() })
}

pub fn list() -> Value {
    let dir = skills_dir();
    let Ok(rd) = std::fs::read_dir(&dir) else { return json!([]) };
    let mut out = Vec::new();
    for entry in rd.flatten() {
        if out.len() >= MAX_SKILL_FILES {
            break;
        }
        let name = entry.file_name().to_string_lossy().to_string();
        let Some(slug) = name.strip_suffix(EXT) else { continue };
        if !slug_ok(slug) {
            continue;
        }
        let path = entry.path();
        let Ok(meta) = entry.metadata() else { continue };
        if !meta.is_file() || meta.len() as usize > MAX_SKILL_BYTES {
            continue;
        }
        let Ok(content) = std::fs::read_to_string(&path) else { continue };
        let modified = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as i64)
            .unwrap_or(0);
        out.push(json!({
            "slug": slug,
            "path": path.to_string_lossy(),
            "content": content.trim_start_matches('\u{feff}'),
            "modifiedAt": modified,
        }));
    }
    json!(out)
}

pub fn create(slug: &str, content: &str) -> Value { create_at(&skills_dir(), slug, content) }
pub(crate) fn create_private(slug:&str,content:&str)->Value {
    create_private_at(&skills_dir(),slug,content)
}
fn create_private_at(root:&Path,slug:&str,content:&str)->Value {
    if let Err(error)=private_source_neutral(content){return fail(&error);}
    create_at(root,slug,content)
}
pub(crate) fn private_source_neutral(content:&str)->Result<(),String> {
    if content.len()>MAX_SKILL_BYTES{return Err("The private skill exceeds its bounded size limit.".into());}
    let src=content.trim_start_matches('\u{feff}').replace("\r\n","\n");
    if !src.starts_with("---\n"){return Ok(());}
    let end=src[4..].find("\n---").ok_or("Repair the private skill's incomplete front matter first.")?+4;
    for line in src[4..end].split('\n') {
        if line.split_once(':').is_some_and(|(key,_)|key.trim().eq_ignore_ascii_case("program")) {
            return Err("This source has a program placement field. Private automation requires omitted placement tags; use the Skills UI to review its provider placement first.".into());
        }
    }
    Ok(())
}
pub(crate) fn update_private(slug:&str,expected:&str,content:&str)->Value {
    if !slug_ok(slug){return fail("Invalid private skill slug.");}
    update_selected_checked(&skills_dir().join(format!("{slug}{EXT}")),expected,content,true,true)
}
fn create_at(root: &std::path::Path, slug: &str, content: &str) -> Value {
    use std::io::Write;
    if !slug_ok(slug) { return fail("That skill name cannot be a file name."); }
    if content.len() > MAX_SKILL_BYTES { return fail("That skill is too large to save."); }
    if let Err(error) = std::fs::create_dir_all(root) { return fail(&error.to_string()); }
    if !no_reparse(root) { return fail("Linked skill folders cannot be changed here."); }
    let mut _parents: Vec<std::fs::File> = Vec::new();
    #[cfg(windows)] {
        use std::os::windows::fs::OpenOptionsExt;
        for parent in root.ancestors() {
            let opened = std::fs::OpenOptions::new().read(true).share_mode(3)
                .custom_flags(0x02000000 | 0x00200000).open(parent);
            match opened { Ok(handle) => _parents.push(handle), Err(_) => return fail("The skills folder is busy. Try again.") }
            if !no_reparse(parent) { return fail("Linked skill folders cannot be changed here."); }
        }
    }
    let target = root.join(format!("{slug}{EXT}"));
    let temporary = root.join(format!(".skill-import-{}.tmp", crate::core::new_uuid()));
    let result = (|| -> std::io::Result<()> {
        let mut file = std::fs::OpenOptions::new().write(true).create_new(true).open(&temporary)?;
        file.write_all(content.as_bytes())?;
        file.sync_all()?;
        drop(file);
        std::fs::hard_link(&temporary, &target)
    })();
    let _ = std::fs::remove_file(&temporary);
    match result {
        Ok(()) => done(&target),
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => fail("This skill is already in Yours. Refresh to see it."),
        Err(_) => fail("The skill could not be added to Yours. The existing files were kept."),
    }
}

pub fn write(slug: &str, content: &str) -> Value {
    let Some(target) = skill_path(slug) else { return fail("That skill name cannot be a file name.") };
    if content.len() > MAX_SKILL_BYTES {
        return fail("That skill is too large to save.");
    }
    if let Err(e) = std::fs::create_dir_all(skills_dir()) {
        return fail(&e.to_string());
    }
    let tmp = target.with_extension("spaleskills.tmp");
    if let Err(e) = std::fs::write(&tmp, content) {
        return fail(&e.to_string());
    }
    if let Err(e) = std::fs::rename(&tmp, &target) {
        let _ = std::fs::remove_file(&tmp);
        return fail(&e.to_string());
    }
    done(&target)
}

pub fn delete(slug: &str) -> Value {
    let Some(target) = skill_path(slug) else { return fail("That skill name cannot be a file name.") };
    if !target.exists() {
        return done(&target);
    }
    match std::fs::remove_file(&target) {
        Ok(()) => done(&target),
        Err(e) => fail(&e.to_string()),
    }
}

fn claude_skills_dir() -> PathBuf {
    home().join(".claude").join("skills")
}

pub fn placement() -> Value {
    let mut claude = serde_json::Map::new();
    if let Ok(rd) = std::fs::read_dir(claude_skills_dir()) {
        for entry in rd.flatten().take(MAX_SKILL_FILES) {
            let slug = entry.file_name().to_string_lossy().to_string();
            if !read_name_ok(&slug) {
                continue;
            }
            let file = entry.path().join("SKILL.md");
            let Ok(meta) = std::fs::metadata(&file) else { continue };
            if !meta.is_file() {
                continue;
            }
            let modified = meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_millis() as i64)
                .unwrap_or(0);
            claude.insert(slug, json!(modified));
        }
    }

    let mut studio = serde_json::Map::new();
    if let Ok(rd) = std::fs::read_dir(skills_dir()) {
        for entry in rd.flatten().take(MAX_SKILL_FILES) {
            let name = entry.file_name().to_string_lossy().to_string();
            let Some(slug) = name.strip_suffix(EXT) else { continue };
            if !slug_ok(slug) {
                continue;
            }
            let modified = entry
                .metadata()
                .ok()
                .and_then(|m| m.modified().ok())
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_millis() as i64)
                .unwrap_or(0);
            studio.insert(slug.to_string(), json!(modified));
        }
    }

    json!({
        "placed": { "claude": claude, "spalestudio": studio },
        "claudeRoot": claude_skills_dir().to_string_lossy(),
    })
}


const MAX_TITLE_BYTES: usize = 8 * 1024;
const MAX_SCAN_ROWS: usize = 800;

fn claude_project_dir(base: &std::path::Path) -> PathBuf {
    base.join(".claude").join("skills")
}

fn agents_project_dir(base: &std::path::Path) -> PathBuf {
    base.join(".agents").join("skills")
}

fn read_head(path: &std::path::Path, cap: usize) -> Option<String> {
    use std::io::Read;
    let mut file = std::fs::File::open(path).ok()?;
    let mut buf = vec![0u8; cap];
    let n = file.read(&mut buf).ok()?;
    buf.truncate(n);
    Some(String::from_utf8_lossy(&buf).into_owned())
}

fn head_title(text: &str, entry: &str) -> Option<String> {
    fn clip(s: &str) -> String {
        s.chars().take(120).collect()
    }
    let same_as_entry = |s: &str| s.eq_ignore_ascii_case(entry.trim());

    let norm = text.trim_start_matches('\u{feff}');
    let mut echo: Option<String> = None;
    let mut lines = norm.lines();
    if lines.next().map(str::trim) == Some("---") {
        for line in lines.by_ref() {
            let t = line.trim();
            if t == "---" {
                break;
            }
            let Some((key, value)) = t.split_once(':') else { continue };
            let key = key.trim().to_ascii_lowercase();
            if key != "title" && key != "name" {
                continue;
            }
            let v = value.trim().trim_matches('"').trim_matches('\'').trim();
            if v.is_empty() {
                continue;
            }
            if same_as_entry(v) {
                if echo.is_none() {
                    echo = Some(clip(v));
                }
                continue;
            }
            return Some(clip(v));
        }
    }
    let mut in_fence = false;
    for line in norm.lines() {
        let lt = line.trim();
        if lt.starts_with("```") || lt.starts_with("~~~") {
            in_fence = !in_fence;
            continue;
        }
        if in_fence {
            continue;
        }
        if let Some(rest) = lt.strip_prefix("# ") {
            let t = rest.trim();
            if !t.is_empty() {
                return Some(clip(t));
            }
        }
    }
    echo
}

fn scan_root(
    out: &mut Vec<Value>,
    root: &std::path::Path,
    scope: &str,
    program: &str,
    ext: Option<&str>,
) {
    let Ok(rd) = std::fs::read_dir(root) else { return };
    let root_text = root.to_string_lossy().to_string();
    let mut seen = 0usize;
    for entry in rd.flatten().take(MAX_SKILL_FILES * 4) {
        if seen >= MAX_SKILL_FILES || out.len() >= MAX_SCAN_ROWS {
            break;
        }
        let raw = entry.file_name().to_string_lossy().to_string();
        let name = match ext {
            Some(e) => match raw.strip_suffix(e) {
                Some(stem) => stem.to_string(),
                None => continue,
            },
            None => raw,
        };
        if !read_name_ok(&name) {
            continue;
        }
        let file = match ext {
            Some(_) => entry.path(),
            None => entry.path().join("SKILL.md"),
        };
        let Ok(meta) = std::fs::metadata(&file) else { continue };
        if !meta.is_file() || meta.len() as usize > MAX_SKILL_BYTES {
            continue;
        }
        seen += 1;
        let modified = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as i64)
            .unwrap_or(0);
        let title = read_head(&file, MAX_TITLE_BYTES)
            .as_deref()
            .and_then(|t| head_title(t, &name))
            .unwrap_or_default();
        let facts = file_facts(&file, &name);
        out.push(json!({
            "sha256": facts["sha256"], "bodySha256": facts["bodySha256"], "bytes": facts["bytes"], "version": facts["version"], "uninstallable": facts["uninstallable"],
            "scope": scope,
            "program": program,
            "name": name,
            "title": title,
            "path": file.to_string_lossy(),
            "root": root_text,
            "modifiedMs": modified,
        }));
    }
}

pub fn scan_installed(project_path: &str) -> Value {
    let mut out: Vec<Value> = Vec::new();
    scan_root(&mut out, &skills_dir(), "user", "spalestudio", Some(EXT));
    scan_root(&mut out, &claude_skills_dir(), "user", "claude", None);

    let p = project_path.trim();
    if !p.is_empty() && crate::core::is_inside_trusted(p) {
        let base = PathBuf::from(p);
        scan_root(&mut out, &claude_project_dir(&base), "project", "claude", None);
        scan_root(&mut out, &agents_project_dir(&base), "project", "agents", None);
        publish_project_claude_skills(&base);
    }
    json!(out)
}


fn claude_skills_file() -> PathBuf {
    crate::core::shared_dir().join("claude-skills.json")
}

const MAX_SHARED_PROJECTS: usize = 60;
const MAX_SHARED_SKILLS: usize = 200;

pub fn publish_project_claude_skills(base: &std::path::Path) {
    let path = base.to_string_lossy().to_string();
    let mut skills: Vec<String> = Vec::new();
    let mut skill_files = serde_json::Map::new();
    if let Ok(rd) = std::fs::read_dir(claude_project_dir(base)) {
        for entry in rd.flatten().take(MAX_SKILL_FILES) {
            let name = entry.file_name().to_string_lossy().to_string();
            if !read_name_ok(&name) || !entry.path().join("SKILL.md").is_file() {
                continue;
            }
            skill_files.insert(name.clone(), file_facts(&entry.path().join("SKILL.md"), &name));
            skills.push(name);
        }
    }
    skills.sort();
    skills.dedup();
    skills.truncate(MAX_SHARED_SKILLS);

    let name = display_name(base).unwrap_or_else(|| path.clone());
    let mut projects = merged_projects(read_shared_projects(), &name, &path, skills, |p| {
        std::path::Path::new(p).is_dir()
    });

    if let Some(row) = projects.last_mut() { row["skillFiles"] = Value::Object(skill_files); }
    let doc = json!({ "updatedAt": crate::core::now_ms(), "projects": projects });
    let file = claude_skills_file();
    if let Some(parent) = file.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let _ = serde_json::to_string(&doc).map(|text| std::fs::write(&file, text));
}

fn merged_projects(
    existing: Vec<Value>, name: &str, path: &str, skills: Vec<String>,
    exists: impl Fn(&str) -> bool,
) -> Vec<Value> {
    let mut projects: Vec<Value> = existing
        .into_iter()
        .filter(|row| {
            let other = row["path"].as_str().unwrap_or_default();
            !other.eq_ignore_ascii_case(path) && exists(other)
        })
        .collect();
    projects.push(json!({ "name": name, "path": path, "skills": skills }));
    if projects.len() > MAX_SHARED_PROJECTS {
        let drop = projects.len() - MAX_SHARED_PROJECTS;
        projects.drain(0..drop);
    }
    projects
}

fn display_name(base: &std::path::Path) -> Option<String> {
    let own = base.file_name()?.to_string_lossy().to_string();
    let is_scope = own.len() == 14 && own.bytes().all(|b| b.is_ascii_hexdigit());
    let parents = base.parent().and_then(|p| Some((p.file_name()?, p.parent()?)));
    if let (true, Some((swarms, up))) = (is_scope, parents) {
        if swarms == "swarms" {
            if let Some(project) = up.parent().and_then(|p| p.file_name()) {
                return Some(format!("{} · swarm", project.to_string_lossy()));
            }
        }
    }
    Some(own)
}

fn read_shared_projects() -> Vec<Value> {
    let Ok(raw) = std::fs::read_to_string(claude_skills_file()) else { return Vec::new() };
    if raw.len() > 256 * 1024 {
        return Vec::new();
    }
    let Ok(doc) = serde_json::from_str::<Value>(raw.trim_start_matches('\u{feff}')) else { return Vec::new() };
    doc["projects"]
        .as_array()
        .map(|rows| {
            rows.iter()
                .filter(|row| row["path"].as_str().is_some_and(|p| !p.is_empty()))
                .take(MAX_SHARED_PROJECTS)
                .cloned()
                .collect()
        })
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn slugs_are_narrow() {
        assert!(slug_ok("seo"));
        assert!(slug_ok("pre-ship-review"));
        assert!(slug_ok("a"));
        assert!(!slug_ok(""));
        assert!(!slug_ok("Ship-It"));
        let user=std::path::Path::new("C:/fixture");
        assert!(selected_skill(&json!({"action":"read","scope":"user","program":"claude","name":"Mixed_Case Skill"}),user,|_|false).is_ok());
        for action in ["write","uninstall"] {assert!(selected_skill(&json!({"action":action,"scope":"user","program":"claude","name":"Mixed_Case Skill"}),user,|_|false).is_err());}
        assert!(!slug_ok("../escape"));
        assert!(!slug_ok("x/y"));
        assert!(!slug_ok("C:\\evil"));
        assert!(!slug_ok("-lead"));
        assert!(!slug_ok(&"a".repeat(65)));
    }

    #[test]
    fn bad_slugs_never_touch_disk() {
        assert_eq!(write("../x", "hi")["success"], json!(false));
        assert_eq!(delete("x/y")["success"], json!(false));
    }

    #[test]
    fn placement_answers_in_the_promised_shape() {
        let p = placement();
        assert!(p.get("placed").and_then(|v| v.get("claude")).is_some());
        assert!(p.get("placed").and_then(|v| v.get("spalestudio")).is_some());
        assert!(p["claudeRoot"].as_str().unwrap_or_default().ends_with("skills"));
    }

    #[test]
    fn a_project_replaces_its_own_entry_and_never_another() {
        let existing = vec![
            json!({ "name": "Other", "path": "D:\\other", "skills": ["spale-seo"] }),
            json!({ "name": "Gone", "path": "D:\\gone", "skills": ["spale-github"] }),
            json!({ "name": "Old", "path": "d:\\PROJECT", "skills": ["stale"] }),
        ];
        let alive = |p: &str| p != "D:\\gone";
        let out = merged_projects(existing, "Project", "D:\\project", vec!["spalecontest-memory".into()], alive);
        assert_eq!(out.len(), 2, "the missing folder is dropped, not kept: {out:?}");
        assert_eq!(out[0]["path"], "D:\\other", "another project is left alone");
        assert_eq!(out[1]["path"], "D:\\project");
        assert_eq!(out[1]["skills"], json!(["spalecontest-memory"]), "the same folder is replaced, not doubled");

        let out = merged_projects(out, "Project", "D:\\project", vec![], |_| true);
        assert_eq!(out.len(), 2);
        assert_eq!(out[1]["skills"], json!([]));

        let many: Vec<Value> = (0..MAX_SHARED_PROJECTS + 20)
            .map(|i| json!({ "name": format!("p{i}"), "path": format!("D:\\p{i}"), "skills": [] }))
            .collect();
        let out = merged_projects(many, "Project", "D:\\project", vec![], |_| true);
        assert_eq!(out.len(), MAX_SHARED_PROJECTS);
        assert_eq!(out[out.len() - 1]["path"], "D:\\project", "the newest entry survives the trim");
    }

    #[test]
    fn a_folder_without_skill_md_is_not_placed() {
        let dir = std::env::temp_dir().join("spalestudio-placement-test");
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("empty-one")).unwrap();
        std::fs::create_dir_all(dir.join("real-one")).unwrap();
        std::fs::write(dir.join("real-one").join("SKILL.md"), "# hi").unwrap();

        let mut found = Vec::new();
        for entry in std::fs::read_dir(&dir).unwrap().flatten() {
            let slug = entry.file_name().to_string_lossy().to_string();
            if slug_ok(&slug) && entry.path().join("SKILL.md").is_file() {
                found.push(slug);
            }
        }
        assert_eq!(found, vec!["real-one".to_string()]);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_read_filter_is_wide_but_not_open() {
        for good in ["Ship-It", "figma-use", "codex_rescue", "Skill 2", "naïve", "a"] {
            assert!(read_name_ok(good), "{good} should be readable");
        }
        for bad in ["", ".", "..", ".hidden", "a/b", "a\\b", "c:evil", "line\nbreak"] {
            assert!(!read_name_ok(bad), "{bad:?} should not be readable");
        }
        assert!(!read_name_ok(&"a".repeat(129)));
        assert!(!slug_ok("Ship-It"));
        assert_eq!(write("Ship-It", "hi")["success"], json!(false));
        assert_eq!(delete("Ship-It")["success"], json!(false));
    }

    #[test]
    fn a_title_comes_from_the_file_or_from_nowhere() {
        assert_eq!(head_title("---\ntitle: Ship it\n---\nbody", "ship").as_deref(), Some("Ship it"));
        assert_eq!(
            head_title("---\nname: \"Pre-ship review\"\n---\n", "pre-ship").as_deref(),
            Some("Pre-ship review"),
        );
        assert_eq!(head_title("# Just a heading\n\ntext", "x").as_deref(), Some("Just a heading"));
        assert_eq!(
            head_title("---\nname: x\n---\n```bash\n# run me\n```\n\n# Real Title\n", "x").as_deref(),
            Some("Real Title"),
        );
        assert_eq!(head_title("```\n# only fenced\n```\n", "x"), None);
        assert_eq!(head_title("---\ncategory: ops\n---\n# Heading", "x").as_deref(), Some("Heading"));
        assert_eq!(head_title("plain text with no heading", "x"), None);
        assert_eq!(head_title("---\ntitle:   \n---\n", "x"), None);
    }

    #[test]
    fn a_name_that_only_repeats_the_folder_is_not_the_title() {
        let text = "---\nname: web-perf\ndescription: measures things\n---\n\n# Web Performance Audit\n\nbody";
        assert_eq!(head_title(text, "web-perf").as_deref(), Some("Web Performance Audit"));
        assert_eq!(head_title(text, "  Web-Perf  ").as_deref(), Some("Web Performance Audit"));
        assert_eq!(head_title(text, "other").as_deref(), Some("web-perf"));
        assert_eq!(head_title("---\nname: agents-sdk\n---\nbody", "agents-sdk").as_deref(), Some("agents-sdk"));
        assert_eq!(
            head_title("---\nname: seo\ntitle: Reach and ranking\n---\n", "seo").as_deref(),
            Some("Reach and ranking"),
        );
    }

    #[test]
    fn scan_answers_an_array_and_asks_before_it_looks() {
        let rows = scan_installed("");
        let rows = rows.as_array().expect("scan_installed answers an array");
        assert!(rows.len() <= MAX_SCAN_ROWS);
        for row in rows {
            for key in ["scope", "program", "name", "title", "path", "root", "modifiedMs"] {
                assert!(row.get(key).is_some(), "row missing {key}: {row}");
            }
            assert_eq!(row["scope"], json!("user"));
            assert!(read_name_ok(row["name"].as_str().unwrap_or_default()));
        }

        let dir = std::env::temp_dir().join("spalestudio-scan-test");
        let _ = std::fs::remove_dir_all(&dir);
        let inner = claude_project_dir(&dir).join("secret-one");
        std::fs::create_dir_all(&inner).unwrap();
        std::fs::write(inner.join("SKILL.md"), "---\ntitle: Secret\n---\n").unwrap();
        assert!(!crate::core::is_inside_trusted(&dir.to_string_lossy()));
        let guarded = scan_installed(&dir.to_string_lossy());
        assert!(
            !guarded.as_array().unwrap().iter().any(|r| r["name"] == json!("secret-one")),
            "an untrusted project folder was read",
        );
        let mut direct = Vec::new();
        scan_root(&mut direct, &claude_project_dir(&dir), "project", "claude", None);
        assert_eq!(direct.len(), 1);
        assert_eq!(direct[0]["name"], json!("secret-one"));
        assert_eq!(direct[0]["title"], json!("Secret"));
        assert_eq!(direct[0]["scope"], json!("project"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn scan_skips_a_folder_with_no_skill_md() {
        let dir = std::env::temp_dir().join("spalestudio-scan-empty");
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("empty-one")).unwrap();
        std::fs::create_dir_all(dir.join("real-one")).unwrap();
        std::fs::write(dir.join("real-one").join("SKILL.md"), "# Real").unwrap();
        let mut rows = Vec::new();
        scan_root(&mut rows, &dir, "project", "agents", None);
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0]["name"], json!("real-one"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn sync_scope_gate_refuses_traversal_unknown_and_untrusted() {
        let home=PathBuf::from("C:/fixture");let request=json!({"scope":"project","program":"claude","project":"C:/untrusted","name":"spalecontest-memory"});
        assert!(selected_skill(&request,&home,|_|false).is_err());
        for (key,value) in [("name","../secret"),("scope","system"),("program","anything")] {let mut r=request.clone();r[key]=json!(value);assert!(selected_skill(&r,&home,|_|true).is_err());}
        assert!(selected_skill(&request,&home,|_|true).unwrap().ends_with(".claude/skills/spalecontest-memory/SKILL.md"));
    }
    #[test]
    fn sync_actual_copies_review_and_cas_preserve_custom_edits() {
        let root=std::env::temp_dir().join(format!("skill-sync-{}",crate::core::new_uuid()));
        let project=root.join("project/.claude/skills/spalecontest-memory");let global=root.join("home/.claude/skills/spalecontest-memory");
        std::fs::create_dir_all(&project).unwrap();std::fs::create_dir_all(&global).unwrap();let old=b"# Old project instruction\n";let current="# Current global instruction\n";
        std::fs::write(project.join("SKILL.md"),old).unwrap();std::fs::write(global.join("SKILL.md"),current).unwrap();
        let mut rows=Vec::new();scan_root(&mut rows,&root.join("project/.claude/skills"),"project","claude",None);scan_root(&mut rows,&root.join("home/.claude/skills"),"user","claude",None);assert_eq!(rows.len(),2);assert_ne!(rows[0]["sha256"],rows[1]["sha256"]);
        let file=project.join("SKILL.md");assert_eq!(update_selected(&file,&digest(old),current,false)["success"],false);std::fs::write(&file,"# Custom edit\n").unwrap();assert_eq!(update_selected(&file,&digest(old),current,true)["success"],false);assert_eq!(std::fs::read_to_string(&file).unwrap(),"# Custom edit\n");
        let out=update_selected(&file,&digest(b"# Custom edit\n"),current,true);assert_eq!(out["success"],true,"{out}");assert_eq!(std::fs::read_to_string(out["backup"].as_str().unwrap()).unwrap(),"# Custom edit\n");assert_eq!(std::fs::read_to_string(file).unwrap(),current);assert_eq!(std::fs::read_to_string(global.join("SKILL.md")).unwrap(),current);let _=std::fs::remove_dir_all(root);
    }
    #[test]
    fn sync_hardlinks_and_write_open_failures_preserve_original() {
        let root=std::env::temp_dir().join(format!("skill-links-{}",crate::core::new_uuid()));std::fs::create_dir_all(&root).unwrap();let f=root.join("SKILL.md");let other=root.join("outside.md");std::fs::write(&f,b"original").unwrap();std::fs::hard_link(&f,&other).unwrap();assert_eq!(update_selected(&f,&digest(b"original"),"replacement",true)["success"],false);assert_eq!(std::fs::read(&other).unwrap(),b"original");std::fs::remove_file(&other).unwrap();let mut perms=std::fs::metadata(&f).unwrap().permissions();perms.set_readonly(true);std::fs::set_permissions(&f,perms).unwrap();assert_eq!(update_selected(&f,&digest(b"original"),"replacement",true)["success"],false);assert_eq!(std::fs::read(&f).unwrap(),b"original");let mut perms=std::fs::metadata(&f).unwrap().permissions();perms.set_readonly(false);std::fs::set_permissions(&f,perms).unwrap();let _=std::fs::remove_dir_all(root);
    }
    #[test]
    fn sync_version_stamp_must_match_real_bytes() {
        let root=std::env::temp_dir().join(format!("skill-stamp-{}",crate::core::new_uuid()));std::fs::create_dir_all(&root).unwrap();let file=root.join("SKILL.md");std::fs::write(&file,b"current").unwrap();let mut stamp=json!({"id":"test","version":"1.0.0"});std::fs::write(root.join(".spale-addon.json"),stamp.to_string()).unwrap();assert!(file_facts(&file,"test")["version"].is_null());stamp["files"]=json!([{"path":"SKILL.md","sha256":digest(b"current")}]);std::fs::write(root.join(".spale-addon.json"),stamp.to_string()).unwrap();assert_eq!(file_facts(&file,"test")["version"],"1.0.0");std::fs::write(&file,b"edited").unwrap();assert!(file_facts(&file,"test")["version"].is_null());let _=std::fs::remove_dir_all(root);
    }

    #[cfg(windows)]
    #[test]
    fn sync_directory_junction_refuses_external_sentinel() {
        let base=std::env::temp_dir().join(format!("spale-skill-junction-{}",crate::core::new_uuid()));
        let outside=base.join("outside"); let inside=base.join("inside");
        std::fs::create_dir_all(&outside).unwrap();std::fs::create_dir_all(&inside).unwrap();
        let file=outside.join("SKILL.md");std::fs::write(&file,"external sentinel").unwrap();
        let link=inside.join("alias");
        let status=std::process::Command::new("cmd.exe").args(["/c","mklink","/J",link.to_str().unwrap(),outside.to_str().unwrap()]).status().unwrap();
        assert!(status.success());
        assert!(locked_file(&link.join("SKILL.md"),true).is_err());
        assert_eq!(std::fs::read_to_string(&file).unwrap(),"external sentinel");
        std::fs::remove_dir(&link).unwrap();std::fs::remove_dir_all(&base).unwrap();
    }

    #[test]
    fn private_skill_create_keeps_existing_and_rejects_invalid_names() {
        let root=std::env::temp_dir().join(format!("spale-skill-create-{}",crate::core::new_uuid()));
        let first=create_at(&root,"draft","first"); assert_eq!(first["success"],true,"{first}");
        assert_eq!(create_at(&root,"draft","second")["success"],false);
        assert_eq!(std::fs::read_to_string(root.join("draft.spaleskills")).unwrap(),"first");
        assert_eq!(create_at(&root,"../escape","bad")["success"],false);
        assert_eq!(create_at(&root,"too-large",&"x".repeat(MAX_SKILL_BYTES+1))["success"],false);
        assert_eq!(std::fs::read_dir(&root).unwrap().count(),1);
        std::fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn private_skill_create_concurrent_imports_have_one_complete_winner() {
        let root=std::env::temp_dir().join(format!("spale-skill-race-{}",crate::core::new_uuid()));
        std::fs::create_dir_all(&root).unwrap();
        let barrier=std::sync::Arc::new(std::sync::Barrier::new(2));
        let threads:Vec<_>=(0..2).map(|n| {let root=root.clone();let barrier=barrier.clone();std::thread::spawn(move||{barrier.wait();create_at(&root,"draft",&n.to_string())})}).collect();
        let results:Vec<_>=threads.into_iter().map(|thread|thread.join().unwrap()).collect();
        assert_eq!(results.iter().filter(|result|result["success"]==true).count(),1);
        assert!(["0","1"].contains(&std::fs::read_to_string(root.join("draft.spaleskills")).unwrap().as_str()));
        assert_eq!(std::fs::read_dir(&root).unwrap().count(),1);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn private_skill_automation_omits_placement_intent_and_keeps_existing_copies() {
        let root=std::env::temp_dir().join(format!("spale-neutral-private-{}",crate::core::new_uuid()));let copies=root.join(".claude/skills/draft");std::fs::create_dir_all(&copies).unwrap();
        std::fs::write(copies.join("SKILL.md"),"existing instruction").unwrap();std::fs::write(copies.join("asset.txt"),"user work").unwrap();
        let source=root.join(".spalecontest/skills");let neutral="---\ntitle: Draft\npublished: draft\n---\nNew private instruction\n";
        assert_eq!(create_private_at(&source,"draft",neutral)["success"],true);assert!(private_source_neutral(neutral).is_ok());
        assert_eq!(std::fs::read_to_string(copies.join("SKILL.md")).unwrap(),"existing instruction");assert_eq!(std::fs::read_to_string(copies.join("asset.txt")).unwrap(),"user work");
        assert_eq!(create_private_at(&source,"tagged","---\nprogram: spalestudio\n---\nbody")["success"],false);assert!(!source.join("tagged.spaleskills").exists());
        assert_eq!(create_at(&source,"manual","---\nprogram: claude\n---\nbody")["success"],true);
        std::fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn private_skill_updates_refuse_old_or_new_placement_tags_inside_the_lock() {
        let root=std::env::temp_dir().join(format!("spale-neutral-update-{}",crate::core::new_uuid()));std::fs::create_dir(&root).unwrap();let path=root.join("draft.spaleskills");
        let tagged="---\nprogram: spalestudio\n---\nbody";let neutral="---\ntitle: Draft\n---\nbody";
        std::fs::write(&path,tagged).unwrap();assert_eq!(update_selected_checked(&path,&digest(tagged.as_bytes()),neutral,true,true)["success"],false);assert_eq!(std::fs::read_to_string(&path).unwrap(),tagged);assert_eq!(std::fs::read_dir(&root).unwrap().count(),1);
        std::fs::write(&path,neutral).unwrap();assert_eq!(update_selected_checked(&path,&digest(neutral.as_bytes()),tagged,true,true)["success"],false);
        let changed="---\ntitle: Changed\n---\nprivate body";assert_eq!(update_selected_checked(&path,&digest(neutral.as_bytes()),changed,true,true)["success"],true);assert_eq!(std::fs::read_to_string(&path).unwrap(),changed);
        for value in ["---\nprogram: claude\n---\nbody","---\n Program : unknown\n---\nbody","---\nprogram: \"\"\n---\nbody"]{assert!(private_source_neutral(value).is_err());}
        assert!(private_source_neutral("---\ntitle: Neutral\n---\nprogram: claude in ordinary Markdown").is_ok());std::fs::remove_dir_all(root).unwrap();
    }


}

#[cfg(test)]
mod uninstall_tests {
    use super::*;
    fn fixture() -> (PathBuf,PathBuf) {
        let root=std::env::temp_dir().join(format!("skill-uninstall-{}",crate::core::new_uuid()));
        let directory=root.join("selected");std::fs::create_dir_all(&directory).unwrap();
        let file=directory.join("SKILL.md");std::fs::write(&file,b"managed instruction").unwrap();
        std::fs::write(directory.join(".spale-addon.json"),json!({"id":"fixture-only","files":[{"path":"SKILL.md","sha256":digest(b"managed instruction")}]}).to_string()).unwrap();
        (root,file)
    }
    #[test]
    fn uninstall_only_exact_managed_copy_and_keep_auxiliary_files() {
        let(root,file)=fixture();let sibling=root.join("sibling.md");std::fs::write(&sibling,b"other client").unwrap();
        let auxiliary=file.parent().unwrap().join("custom.txt");std::fs::write(&auxiliary,b"user data").unwrap();
        assert_eq!(file_facts(&file,"fixture-only")["uninstallable"],true);
        let result=uninstall_selected(&file,"fixture-only",&digest(b"managed instruction"));assert_eq!(result["success"],true,"{result}");
        assert!(!file.exists());assert_eq!(std::fs::read(&sibling).unwrap(),b"other client");assert_eq!(std::fs::read(&auxiliary).unwrap(),b"user data");
        std::fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn uninstall_refuses_modified_unmanaged_and_stale_selections() {
        let(root,file)=fixture();std::fs::write(&file,b"local edits").unwrap();
        assert_eq!(file_facts(&file,"fixture-only")["uninstallable"],false);
        for expected in [digest(b"managed instruction"),digest(b"local edits")] {
            assert_eq!(uninstall_selected(&file,"fixture-only",&expected)["success"],false);
            assert_eq!(std::fs::read(&file).unwrap(),b"local edits");
        }
        std::fs::remove_file(file.parent().unwrap().join(".spale-addon.json")).unwrap();
        assert_eq!(uninstall_selected(&file,"fixture-only",&digest(b"local edits"))["success"],false);
        std::fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn uninstall_rejects_hardlinks_and_library_file() {
        let(root,file)=fixture();let link=root.join("linked.md");std::fs::hard_link(&file,&link).unwrap();
        assert_eq!(uninstall_selected(&file,"fixture-only",&digest(b"managed instruction"))["success"],false);
        assert_eq!(std::fs::read(&link).unwrap(),b"managed instruction");std::fs::remove_file(&link).unwrap();
        let library=root.join("fixture-only.spaleskills");std::fs::write(&library,b"managed instruction").unwrap();
        assert_eq!(uninstall_selected(&library,"fixture-only",&digest(b"managed instruction"))["success"],false);
        assert!(library.exists());std::fs::remove_dir_all(root).unwrap();
    }
}
