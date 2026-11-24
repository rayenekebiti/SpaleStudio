use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    fs::{File, OpenOptions},
    io::{Read, Write},
    path::Path,
};

const MAX_FILE: usize = 128 * 1024;
fn hash(value: &Value) -> String {
    Sha256::digest(value.to_string().as_bytes())
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}
fn lists(value: &Value) -> Result<Value, String> {
    let mut result = json!({});
    for (key, max) in [("watchlist", 200), ("exes", 260)] {
        let entries = value[key]
            .as_array()
            .filter(|v| v.len() <= 100)
            .ok_or("Game Mode accepts at most 100 titles and 100 executable basenames")?;
        let mut seen = std::collections::BTreeSet::new();
        let mut out = Vec::new();
        for entry in entries {
            let text = entry
                .as_str()
                .filter(|s| {
                    !s.is_empty()
                        && s.len() <= max
                        && s.trim() == *s
                        && !s.chars().any(char::is_control)
                })
                .ok_or("Game Mode entries must be bounded nonempty text")?;
            let identity = text.to_lowercase();
            if !seen.insert(identity.clone()) {
                return Err("Game Mode entries must be unique ignoring case".into());
            }
            if key == "exes"
                && (!identity.ends_with(".exe")
                    || text.contains(['\\', '/', ':', '*', '?', '"', '<', '>', '|'])
                    || text.starts_with('.'))
            {
                return Err(
                    "Choose executable basenames ending in .exe, without paths or wildcards".into(),
                );
            }
            out.push(if key == "exes" { identity } else { text.into() });
        }
        result[key] = json!(out);
    }
    Ok(result)
}
fn file(path: &Path, write: bool) -> Result<Option<File>, String> {
    use std::os::windows::{fs::OpenOptionsExt, io::AsRawHandle};
    use windows::Win32::{
        Foundation::HANDLE,
        Storage::FileSystem::{GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION},
    };
    let mut options = OpenOptions::new();
    options.read(true).share_mode(1).custom_flags(0x00200000);
    if write {
        options.access_mode(0x80000000 | 0x00010000);
    }
    let opened = match options.open(path) {
        Ok(file) => file,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(_) => return Err("Game Mode preferences are unavailable or busy".into()),
    };
    let meta = opened
        .metadata()
        .map_err(|_| "Game Mode file metadata is unavailable")?;
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    unsafe { GetFileInformationByHandle(HANDLE(opened.as_raw_handle()), &mut info) }
        .map_err(|_| "Game Mode file identity is unavailable")?;
    if !meta.is_file()
        || meta.len() > MAX_FILE as u64
        || info.dwFileAttributes & 0x400 != 0
        || info.nNumberOfLinks != 1
    {
        return Err("Game Mode preferences must be a bounded regular unlinked file".into());
    }
    Ok(Some(opened))
}
fn bytes(file: &mut Option<File>) -> Result<Vec<u8>, String> {
    let mut bytes = Vec::new();
    if let Some(file) = file {
        file.take(MAX_FILE as u64 + 1)
            .read_to_end(&mut bytes)
            .map_err(|_| "Cannot read Game Mode preferences")?;
    }
    if bytes.len() > MAX_FILE {
        return Err("Game Mode preferences grew beyond the limit".into());
    }
    Ok(bytes)
}
fn view(current: &Value, saved: &[u8], exists: bool, account: &str) -> Result<Value, String> {
    let mut configuration = lists(current)?;
    configuration["enabled"] = json!(current["enabled"] == true);
    let persisted: Value = if exists {
        serde_json::from_slice(saved).map_err(|_| "Saved Game Mode preferences are invalid")?
    } else {
        json!({})
    };
    if !persisted.is_object() {
        return Err("Saved Game Mode preferences are invalid".into());
    }
    let mut disk = if exists {
        lists(
            &json!({"watchlist":persisted.get("watchlist").cloned().unwrap_or_else(||json!([])),"exes":persisted.get("exes").cloned().unwrap_or_else(||json!([]))}),
        )?
    } else {
        json!({"watchlist":[],"exes":[]})
    };
    disk["enabled"] = json!(persisted["enabled"] == true);
    Ok(
        json!({"scope":"OS-profile Game Mode notification suppression rules","configuration":configuration,"persistedMatchesRuntime":!exists||disk==configuration,"revision":hash(&json!([account,configuration,exists,saved])),"accountBinding":account,"executesPrograms":false,"enumeratesDesktopWindows":false}),
    )
}
fn capture(current: &Value, path: &Path, account: &str) -> Result<Value, String> {
    let _parents = crate::automation_browser::lock_directory(
        path.parent().ok_or("Game Mode folder unavailable")?,
    )?;
    let mut original = file(path, false)?;
    let exists = original.is_some();
    view(current, &bytes(&mut original)?, exists, account)
}
fn checked_input(input: &Value, updating: bool) -> Result<Option<Value>, String> {
    let object = input
        .as_object()
        .ok_or("Game Mode arguments must be an object")?;
    if !updating {
        return if object.is_empty() {
            Ok(None)
        } else {
            Err("Game Mode configuration read takes no arguments".into())
        };
    }
    if object.len() != 3
        || object
            .keys()
            .any(|key| !["expectedRevision", "watchlist", "exes"].contains(&key.as_str()))
        || !input["expectedRevision"]
            .as_str()
            .is_some_and(|s| s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit()))
    {
        return Err("Choose exact Game Mode lists and the last-read revision".into());
    }
    lists(input).map(Some)
}
fn plan(current: Value, input: &Value, change: Option<Value>) -> Result<Value, String> {
    let Some(change) = change else {
        return Ok(current);
    };
    if current["revision"] != input["expectedRevision"] {
        return Err("Game Mode changed; read game_mode_configuration again".into());
    }
    if current["persistedMatchesRuntime"] != true {
        return Err(
            "Game Mode was edited outside the app; reload its settings before changing them".into(),
        );
    }
    Ok(
        json!({"before":current,"change":change,"effect":"Replace only the displayed lists used to suppress Studio notifications. This resets current game detection and may release held notifications. The enabled flag and unrelated saved fields remain unchanged. Programs are never opened or executed."}),
    )
}
pub fn handles(name: &str) -> bool {
    matches!(
        name,
        "game_mode_configuration" | "game_mode_configuration_update" | "game_mode_open_windows"
    )
}
pub fn preflight(name: &str, input: &Value) -> Result<Value, String> {
    if !handles(name) {
        return Err("Unknown Game Mode automation operation".into());
    }
    let change = checked_input(input, name.ends_with("_update"))?;
    let account =
        crate::automation::current_account_binding().ok_or("Game Mode needs a verified account")?;
    if name=="game_mode_open_windows" {return Ok(window_review(&account));}
    crate::gamemode::automation_owned(|current, path| {
        plan(capture(current, path, &account)?, input, change)
    })
}
fn rename_held(file: &File, name: &std::ffi::OsStr) -> Result<(), String> {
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
    let mut buffer = vec![0usize; size.div_ceil(std::mem::size_of::<usize>())];
    let status = unsafe {
        let info = buffer.as_mut_ptr().cast::<FILE_RENAME_INFO>();
        std::ptr::write(info, FILE_RENAME_INFO::default());
        (*info).Anonymous.ReplaceIfExists = false;
        (*info).FileNameLength = (name.len() * 2) as u32;
        std::ptr::copy_nonoverlapping(name.as_ptr(), (*info).FileName.as_mut_ptr(), name.len());
        let mut io = IoStatus {
            status: 0,
            information: 0,
        };
        NtSetInformationFile(file.as_raw_handle(), &mut io, info.cast(), size as u32, 10)
    };
    if status < 0 {
        Err("Game Mode publication target changed or is busy".into())
    } else {
        Ok(())
    }
}
fn delete_held(file: &File) -> Result<(), String> {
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
    .map_err(|_| "Game Mode recovery file could not be removed".into())
}
fn apply_at(
    current: &mut Value,
    path: &Path,
    account: &str,
    input: &Value,
    review: &Value,
) -> Result<Value, String> {
    use std::os::windows::fs::OpenOptionsExt;
    let change = checked_input(input, true)?.unwrap();
    let parent = path.parent().ok_or("Game Mode folder unavailable")?;
    let _parents = crate::automation_browser::lock_directory(parent)?;
    let mut original = file(path, true)?;
    let exists = original.is_some();
    let saved = bytes(&mut original)?;
    let before = view(current, &saved, exists, account)?;
    if plan(before.clone(), input, Some(change.clone()))? != *review {
        return Err("Game Mode preferences changed after review".into());
    }
    let mut next: Value = if exists {
        serde_json::from_slice(&saved).map_err(|_| "Invalid Game Mode settings")?
    } else {
        json!({})
    };
    next["watchlist"] = change["watchlist"].clone();
    next["exes"] = change["exes"].clone();
    next["enabled"] = before["configuration"]["enabled"].clone();
    let encoded =
        serde_json::to_vec_pretty(&next).map_err(|_| "Cannot encode Game Mode preferences")?;
    if encoded.len() > MAX_FILE {
        return Err("Updated Game Mode preferences exceed the limit".into());
    }
    let mut next_current = current.clone();
    next_current["watchlist"] = change["watchlist"].clone();
    next_current["exes"] = change["exes"].clone();
    next_current["active"] = json!(false);
    next_current["title"] = Value::Null;
    let fresh = view(&next_current, &encoded, true, account)?;
    let target_name = path.file_name().ok_or("Invalid Game Mode target")?;
    let stage_path = parent.join(format!(".game-mode-stage-{}", crate::core::new_uuid()));
    let recovery = parent.join(format!(
        ".game-mode-recovery-{}.json",
        crate::core::new_uuid()
    ));
    let mut stage = OpenOptions::new()
        .write(true)
        .read(true)
        .access_mode(0x80000000 | 0x40000000 | 0x00010000)
        .share_mode(0)
        .create_new(true)
        .open(stage_path)
        .map_err(|_| "Cannot stage Game Mode preferences")?;
    let mut published = false;
    let result = (|| {
        stage
            .write_all(&encoded)
            .and_then(|_| stage.sync_all())
            .map_err(|_| "Cannot save Game Mode preferences")?;
        if let Some(original) = original.as_ref() {
            rename_held(original, recovery.file_name().unwrap())?;
        }
        if let Err(error) = rename_held(&stage, target_name) {
            if let Some(original) = original.as_ref() {
                if rename_held(original, target_name).is_err() {
                    return Err(format!(
                        "{error}; original preferences are preserved at {}",
                        recovery.display()
                    ));
                }
            }
            return Err(error);
        }
        published = true;
        *current = next_current;
        let retained = original
            .as_ref()
            .is_some_and(|file| delete_held(file).is_err());
        Ok(
            json!({"updated":true,"configuration":fresh["configuration"],"revision":fresh["revision"],"executesPrograms":false,"recoveryPath":if retained{Some(recovery)}else{None}}),
        )
    })();
    if result.is_err() && !published {
        let _ = delete_held(&stage);
    }
    result
}
pub fn execute(
    app: &tauri::AppHandle,
    name: &str,
    input: &Value,
    review: &Value,
) -> Result<Value, String> {
    if name=="game_mode_open_windows" {
        if &preflight(name,input)?!=review{return Err("Game Mode account changed after review".into());}
        let result=open_window_choices()?;
        if &preflight(name,input)?!=review{return Err("Game Mode account changed during the approved read".into());}
        return Ok(result);
    }
    if name == "game_mode_configuration" {
        return preflight(name, input);
    }
    if name != "game_mode_configuration_update" {
        return Err("Unknown Game Mode automation operation".into());
    }
    let account =
        crate::automation::current_account_binding().ok_or("Game Mode needs a verified account")?;
    let result = crate::gamemode::automation_owned(|current, path| {
        apply_at(current, path, &account, input, review)
    })?;
    use tauri::Manager;
    let events = app.state::<std::sync::Arc<crate::Events>>();
    crate::gamemode::changed(&crate::gamemode::get(), &|name, payload| {
        events.emit(name, payload)
    });
    Ok(result)
}

fn window_review(account:&str)->Value{
    json!({"accountBinding":account,"effect":"Read up to 100 visible top-level window titles and executable basenames from other programs in this Windows session, for the existing Game Mode picker. Titles can reveal private document names. No window content, full paths, handles, process arguments, control, screenshots, launch or settings change.","maxItems":100,"scanLimit":2000,"budgetMs":500})
}
fn window_choice(title:&str,executable:&str)->Option<Value>{
    let basename=executable.rsplit(['\\','/']).next().unwrap_or("");
    let title=title.trim();
    if title.is_empty()||title.len()>200||title.chars().any(char::is_control)
        ||basename.len()>260||!basename.to_ascii_lowercase().ends_with(".exe")
        ||basename.contains([':','*','?','"','<','>','|'])||basename.chars().any(char::is_control)
        ||["spale-shell.exe","spalestudio.exe","spalestudiocompetition.exe"].contains(&basename.to_ascii_lowercase().as_str()) {return None;}
    Some(json!({"title":title,"executable":basename}))
}
fn open_window_choices()->Result<Value,String>{
    use std::time::{Duration,Instant};
    use windows::{core::{PWSTR,BOOL},Win32::{Foundation::{HWND,LPARAM,CloseHandle},UI::WindowsAndMessaging::{EnumWindows,IsWindowVisible,GetWindowTextW,GetWindowThreadProcessId},System::Threading::{OpenProcess,QueryFullProcessImageNameW,PROCESS_NAME_WIN32,PROCESS_QUERY_LIMITED_INFORMATION}}};
    struct Scan {rows:Vec<Value>,seen:std::collections::BTreeSet<String>,visited:usize,truncated:bool,start:Instant}
    unsafe extern "system" fn visit(window:HWND,data:LPARAM)->BOOL {
        let scan=&mut *(data.0 as *mut Scan);scan.visited+=1;
        if scan.visited>2000||scan.rows.len()>=100||scan.start.elapsed()>Duration::from_millis(500){scan.truncated=true;return BOOL(0);}
        if !IsWindowVisible(window).as_bool(){return BOOL(1);}
        let mut pid=0;GetWindowThreadProcessId(window,Some(&mut pid));
        if pid==0||pid==std::process::id(){return BOOL(1);}
        let mut title=[0u16;201];let count=GetWindowTextW(window,&mut title);
        if count<=0||count as usize>=title.len()-1{return BOOL(1);}
        let Ok(process)=OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION,false,pid) else{return BOOL(1)};
        let mut path=[0u16;32768];let mut length=path.len() as u32;
        let success=QueryFullProcessImageNameW(process,PROCESS_NAME_WIN32,PWSTR(path.as_mut_ptr()),&mut length).is_ok();let _=CloseHandle(process);
        if success {if let Some(row)=window_choice(&String::from_utf16_lossy(&title[..count as usize]),&String::from_utf16_lossy(&path[..length as usize])) {if scan.seen.insert(row.to_string()){scan.rows.push(row);}}}
        BOOL(1)
    }
    let mut scan=Scan{rows:Vec::new(),seen:Default::default(),visited:0,truncated:false,start:Instant::now()};
    let result=unsafe{EnumWindows(Some(visit),LPARAM((&mut scan as *mut Scan) as isize))};
    if result.is_err()&&!scan.truncated{return Err("Visible-window choices are unavailable".into());}
    Ok(json!({"windows":scan.rows,"truncated":scan.truncated,"enumerated":true,"scope":"current Windows desktop session","readOnly":true}))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]fn automation_gamemode_window_choice_omits_paths_and_control_authority(){
        assert_eq!(window_choice("Example game",r"C:\Games\game.exe"),Some(json!({"title":"Example game","executable":"game.exe"})));
        for (title,exe) in [("", "game.exe"),("private\ntext","game.exe"),("Studio","SpaleStudio.exe"),("bad","game.exe:stream"),("long", "script.ps1")] {assert!(window_choice(title,exe).is_none());}
        assert!(window_choice(&"x".repeat(201),"game.exe").is_none());
        let review=window_review("fixture");assert_eq!(review["maxItems"],100);assert!(review.to_string().contains("private document names"));
    }
    fn state() -> Value {
        json!({"enabled":true,"active":true,"title":"Private running title","held":2,"watchlist":["Existing game"],"exes":["existing.exe"]})
    }
    #[test]
    fn automation_gamemode_validation_and_projection_are_finite() {
        let result = view(&state(), b"", false, "account-a").unwrap();
        assert!(!result.to_string().contains("Private running title"));
        assert_eq!(result["configuration"]["enabled"], true);
        assert_ne!(
            result["revision"],
            view(&state(), b"", false, "account-b").unwrap()["revision"]
        );
        for bad in [
            json!({"watchlist":["A","a"],"exes":[]}),
            json!({"watchlist":["bad\nline"],"exes":[]}),
            json!({"watchlist":[],"exes":["C:/app.exe"]}),
            json!({"watchlist":[],"exes":["*.exe"]}),
            json!({"watchlist":[],"exes":["script.cmd"]}),
        ] {
            assert!(lists(&bad).is_err());
        }
        assert_eq!(
            lists(&json!({"watchlist":["Known title"],"exes":["Game.EXE"]})).unwrap()["exes"],
            json!(["game.exe"])
        );
    }
    #[test]
    fn automation_gamemode_publication_preserves_owner_and_concurrent_data() {
        let root = std::env::temp_dir().join(format!(
            "spale-gamemode-fixture-{}",
            crate::core::new_uuid()
        ));
        std::fs::create_dir(&root).unwrap();
        let path = root.join("game-mode.json");
        let mut current = state();
        let original = json!({"enabled":true,"watchlist":["Existing game"],"exes":["existing.exe"],"unrelated":"retained"});
        std::fs::write(&path, original.to_string()).unwrap();
        let captured = capture(&current, &path, "account-a").unwrap();
        let input = json!({"expectedRevision":captured["revision"],"watchlist":["New game"],"exes":["new.exe"]});
        let review = plan(captured, &input, checked_input(&input, true).unwrap()).unwrap();
        let mut concurrent = original.clone();
        concurrent["unrelated"] = json!("external edit");
        std::fs::write(&path, concurrent.to_string()).unwrap();
        assert!(apply_at(&mut current, &path, "account-a", &input, &review).is_err());
        assert_eq!(current, state());
        assert_eq!(
            std::fs::read_to_string(&path).unwrap(),
            concurrent.to_string()
        );
        std::fs::write(&path, original.to_string()).unwrap();
        let result = apply_at(&mut current, &path, "account-a", &input, &review).unwrap();
        assert_eq!(result["updated"], true);
        assert_eq!(current["enabled"], true);
        assert_eq!(current["held"], 2);
        assert_eq!(current["active"], false);
        assert!(current["title"].is_null());
        let saved: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        assert_eq!(saved["unrelated"], "retained");
        assert_eq!(saved["watchlist"], json!(["New game"]));
        assert_eq!(std::fs::read_dir(&root).unwrap().count(), 1);
        let alias = root.join("alias.json");
        std::fs::hard_link(&path, &alias).unwrap();
        assert!(capture(&current, &path, "account-a").is_err());
        std::fs::remove_dir_all(root).unwrap();
    }
}
