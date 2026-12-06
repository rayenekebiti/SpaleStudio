use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};
use std::{fs::{self, File, OpenOptions}, io::{Read, Write}, path::{Path, PathBuf}, process::{Command, Stdio}, sync::{Mutex, OnceLock}, time::{Duration, Instant}};

const MAX_CONFIG: u64 = 1024 * 1024;
const KEYS: &[&str] = &["user.name", "user.email", "init.defaultBranch", "pull.rebase", "push.default", "core.autocrlf"];
fn serial() -> &'static Mutex<()> { static LOCK: Mutex<()> = Mutex::new(()); &LOCK }
fn revision(bytes: &[u8]) -> String {
    static SALT: OnceLock<String> = OnceLock::new();
    let mut h = Sha256::new(); h.update(SALT.get_or_init(crate::core::new_uuid).as_bytes()); h.update(bytes);
    h.finalize().iter().map(|b|format!("{b:02x}")).collect()
}
fn config_revision(bytes:&[u8],exists:bool)->String{let mut state=vec![u8::from(exists)];state.extend_from_slice(bytes);revision(&state)}
fn field<'a>(a: &'a Value, key: &str) -> Result<&'a str, String> { a[key].as_str().ok_or_else(||format!("Missing {key}")) }
pub fn handles(name: &str) -> bool { matches!(name, "settings_global_git" | "settings_global_git_update" | "settings_global_shortcuts" | "settings_global_shortcut_update") }
fn git_target() -> Result<PathBuf, String> {
    let home = std::env::var_os("HOME").filter(|s| !s.is_empty()).or_else(||std::env::var_os("USERPROFILE")).ok_or("Git home is unavailable")?;
    let home = PathBuf::from(home);
    if !home.is_absolute() || home.to_string_lossy().starts_with(r"\\") { return Err("Global Git preferences need an existing local home folder".into()); }
    if std::env::var_os("GIT_CONFIG_GLOBAL").is_some() { return Err("An explicit GIT_CONFIG_GLOBAL override is active; configure that target in Git itself".into()); }
    Ok(home.join(".gitconfig"))
}
fn regular(file: &File) -> Result<(), String> {
    let meta = file.metadata().map_err(|_|"Cannot inspect global Git config")?;
    if !meta.is_file() || meta.len() > MAX_CONFIG { return Err("Global Git config must be a regular file of at most 1 MiB".into()); }
    #[cfg(windows)] {
        use std::os::windows::io::AsRawHandle;
        use windows::Win32::{Foundation::HANDLE, Storage::FileSystem::{GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION}};
        let mut info = BY_HANDLE_FILE_INFORMATION::default();
        unsafe { GetFileInformationByHandle(HANDLE(file.as_raw_handle()), &mut info) }.map_err(|_|"Cannot inspect global Git identity")?;
        if info.dwFileAttributes & 0x400 != 0 || info.nNumberOfLinks != 1 { return Err("Linked global Git config requires its owning configuration workflow".into()); }
    }
    Ok(())
}
fn open_config(path: &Path, delete: bool) -> Result<Option<File>, String> {
    let mut opts = OpenOptions::new(); opts.read(true);
    #[cfg(windows)] { use std::os::windows::fs::OpenOptionsExt; opts.share_mode(1).custom_flags(0x00200000); if delete { opts.access_mode(0x80000000 | 0x00010000); } }
    match opts.open(path) { Ok(f) => { regular(&f)?; Ok(Some(f)) }, Err(e) if e.kind()==std::io::ErrorKind::NotFound => Ok(None), Err(_) => Err("Global Git config is busy or unavailable".into()) }
}
fn config_bytes(file: &mut Option<File>) -> Result<Vec<u8>, String> {
    let mut bytes = Vec::new();
    if let Some(f) = file { f.take(MAX_CONFIG + 1).read_to_end(&mut bytes).map_err(|_|"Cannot read global Git config")?; }
    if bytes.len() as u64 > MAX_CONFIG { return Err("Global Git config exceeds 1 MiB".into()); } Ok(bytes)
}
fn git_executable() -> Result<PathBuf, String> {
    use windows::Win32::UI::Shell::{FOLDERID_ProgramFiles,SHGetKnownFolderPath,KNOWN_FOLDER_FLAG};
    #[link(name="ole32")] unsafe extern "system" {fn CoTaskMemFree(ptr:*const std::ffi::c_void);}
    let wide=unsafe{SHGetKnownFolderPath(&FOLDERID_ProgramFiles,KNOWN_FOLDER_FLAG(0),None)}.map_err(|_|"Windows Program Files is unavailable")?;
    let base=unsafe{wide.to_string()}.map_err(|_|"Windows Program Files path is invalid");unsafe{CoTaskMemFree(wide.0.cast());}
    let git=PathBuf::from(base?).join("Git");let exe=git.join(crate::automation_files_git::reviewed::git_toolchain(&git)).join("bin/git.exe");
    if !exe.is_file(){return Err("Standard installed Git for Windows is unavailable; use the existing Git configuration UI for another installation".into());}
    Ok(exe)
}
fn config_values(exe: &Path, bytes: &[u8]) -> Result<Value, String> {
    let (_image,_parents,_hash)=tool_identity(exe)?;
    let mut c=Command::new(exe);
    #[cfg(windows)] { use std::os::windows::process::CommandExt; c.creation_flags(0x08000000); }
    for (key, _) in std::env::vars_os() { if key.to_string_lossy().to_ascii_uppercase().starts_with("GIT_") || key.to_string_lossy().to_ascii_uppercase().starts_with("SPALE_AUTOMATION_") { c.env_remove(key); } }
    c.current_dir(exe.parent().ok_or("Installed Git has no folder")?).env("GIT_CONFIG_NOSYSTEM","1").env("GIT_CONFIG_GLOBAL","NUL").env("GIT_TERMINAL_PROMPT","0");
    c.args(["config","--no-includes","--file","-","--null","--get-regexp",r"^(user\.(name|email)|init\.defaultbranch|pull\.rebase|push\.default|core\.autocrlf)$"]).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null());
    let mut child=c.spawn().map_err(|_|"Git config parser is unavailable")?;
    let input=bytes.to_vec(); let mut stdin=child.stdin.take().unwrap();
    let (write_tx,writer)=std::sync::mpsc::channel();std::thread::spawn(move ||{let _=write_tx.send(stdin.write_all(&input));});
    let mut stdout=child.stdout.take().unwrap();
    let (read_tx,reader)=std::sync::mpsc::channel();std::thread::spawn(move || { let mut bytes=Vec::new(); let result=(&mut stdout).take(65537).read_to_end(&mut bytes);let _=read_tx.send((result,bytes)); });
    let started=Instant::now(); let status=loop { match child.try_wait() { Ok(Some(status))=>break status, Ok(None) if started.elapsed()<Duration::from_secs(5)=>std::thread::sleep(Duration::from_millis(10)), _=>{let _=child.kill();let _=child.wait();return Err("Git config parser timed out or failed".into());} } };
    writer.recv_timeout(Duration::from_secs(1)).map_err(|_|"Git config input failed")?.map_err(|_|"Git config input was not accepted")?;
    let (result,bytes)=reader.recv_timeout(Duration::from_secs(1)).map_err(|_|"Git config output failed")?; result.map_err(|_|"Git config output unavailable")?;
    if bytes.len()>65536 || !matches!(status.code(),Some(0|1)) { return Err("Global Git config is malformed or exceeds supported preference limits".into()); }
    let text=String::from_utf8(bytes).map_err(|_|"Git preferences must be UTF-8")?;
    let mut values=Map::new();
    for item in text.split('\0').filter(|s|!s.is_empty()) { let (key,value)=item.split_once('\n').ok_or("Invalid Git config projection")?; let key=KEYS.iter().find(|k|k.eq_ignore_ascii_case(key)).ok_or("Unexpected Git preference")?; if value.len()>4096 {return Err("A Git preference exceeds 4096 bytes".into());} values.insert((*key).into(),json!(value)); }
    Ok(Value::Object(values))
}
fn tool_identity(exe:&Path)->Result<(File,Vec<File>,String),String>{
    use std::os::windows::fs::OpenOptionsExt;
    let parents=crate::automation_browser::lock_directory(exe.parent().ok_or("Git executable parent unavailable")?)?;
    let mut image=OpenOptions::new().read(true).share_mode(1).custom_flags(0x00200000).open(exe).map_err(|_|"Git executable is busy or unavailable")?;
    let meta=image.metadata().map_err(|_|"Cannot inspect Git executable")?;
    use std::os::windows::fs::MetadataExt;
    if !meta.is_file()||meta.len()>128*1024*1024||meta.file_attributes()&0x400!=0{return Err("Installed Git executable is unsupported".into());}
    let mut hash=Sha256::new();let mut buf=[0u8;65536];loop{let n=image.read(&mut buf).map_err(|_|"Cannot fingerprint installed Git")?;if n==0{break;}hash.update(&buf[..n]);}
    Ok((image,parents,hash.finalize().iter().map(|b|format!("{b:02x}")).collect()))
}
fn changes(a: &Value) -> Result<&Map<String,Value>,String> {
    let values=a["values"].as_object().filter(|v|!v.is_empty()&&v.len()<=6).ok_or("Select 1-6 global Git preferences")?;
    for (key,value) in values { let s=value.as_str().ok_or("Git preference must be text")?;
        if !KEYS.contains(&key.as_str()) || s.is_empty() || s.len()>320 || s.trim()!=s || s.chars().any(char::is_control) {return Err("Unsupported global Git preference or value".into());}
        let valid=match key.as_str() { "user.name"=>s.len()<=128&&!s.contains(['<','>']), "user.email"=>s.contains('@')&&!s.contains(['<','>',' ']), "init.defaultBranch"=>!s.starts_with(['-','/','.'])&&!s.ends_with(['/', '.'])&&!s.ends_with(".lock")&&!s.contains("..")&&s.chars().all(|c|c.is_ascii_alphanumeric()||"_-/ .".contains(c))&&!s.contains(' '), "pull.rebase"=>["true","false","merges","interactive"].contains(&s), "push.default"=>["nothing","current","upstream","simple","matching"].contains(&s), "core.autocrlf"=>["true","false","input"].contains(&s), _=>false };
        if !valid {return Err(format!("Invalid value for {key}"));}
    } Ok(values)
}
fn append_values(bytes: &[u8], values: &Map<String,Value>) -> Result<Vec<u8>,String> {
    let mut next=bytes.to_vec(); if !next.is_empty()&&!next.ends_with(b"\n") {next.push(b'\n');}
    next.extend_from_slice(b"\n# Explicit SpaleStudio global preference update\n");
    for (key,value) in values {let (section,name)=key.split_once('.').ok_or("Invalid preference")?;let value=value.as_str().unwrap().replace('\\',"\\\\").replace('"',"\\\"");next.extend_from_slice(format!("[{section}]\n\t{name} = \"{value}\"\n").as_bytes());}
    if next.len() as u64>MAX_CONFIG {return Err("Updated global Git config would exceed 1 MiB".into());} Ok(next)
}
fn git_view_at(path: &Path, exe: &Path) -> Result<(Value,Vec<u8>),String> {
    let _parents=crate::automation_browser::lock_directory(path.parent().ok_or("Git config parent unavailable")?)?;
    let mut file=open_config(path,false)?;let exists=file.is_some();let bytes=config_bytes(&mut file)?;
    let values=config_values(exe,&bytes)?;
    Ok((json!({"scope":"OS-user primary global Git preferences; affects other repositories", "path":path,"exists":exists,"values":values,"revision":config_revision(&bytes,exists),"includesRead":false,"credentialsReturned":false}),bytes))
}
fn shortcut_view(uid:Option<i64>, settings:&Value)->Result<Value,String>{
    let mut values=Map::new();
    for key in crate::shortcuts::KNOWN_IDS { let value=settings["shortcutMap"][key].as_str().unwrap_or("");if value.len()>64{return Err("Saved global shortcut exceeds 64 bytes".into());}values.insert(key.into(),json!(value)); }
    let revision=revision(&serde_json::to_vec(&json!([uid,values])).unwrap());
    Ok(json!({"scope":"persistent OS-global app hotkeys; applies while Studio is running", "shortcuts":values,"revision":revision,"profileId":uid}))
}
fn shortcuts()->Result<Value,String>{ let uid=crate::data::current_user_id_existing()?;shortcut_view(uid,&crate::core::read_settings(uid)) }
fn shortcut_change(a:&Value)->Result<(),String>{ let id=field(a,"id")?;let keys=field(a,"keys")?; if !crate::shortcuts::KNOWN_IDS.contains(&id)||keys.len()>64||keys.chars().any(char::is_control)||(!keys.is_empty()&&crate::shortcuts::translate(keys).is_none()){return Err("Choose a supported global hotkey id and one valid chord, or empty text to disable it".into());}Ok(()) }
pub fn preflight(name:&str,a:&Value)->Result<Value,String>{
    if name.starts_with("settings_global_git") { let path=git_target()?;let exe=git_executable()?;let (mut view,bytes)=git_view_at(&path,&exe)?;
        if name=="settings_global_git_update" {let values=changes(a)?;if a["expectedRevision"]!=view["revision"]{return Err("Global Git preferences changed; read them again".into());}let next=append_values(&bytes,values)?;view["after"]=config_values(&exe,&next)?;view["recovery"] = json!("Original config is kept under a unique sibling recovery name only until publication succeeds; interrupted publication keeps it for recovery.");}
        view["gitExecutable"]=json!(exe);view["gitExecutableSha256"]=json!(tool_identity(&exe)?.2);Ok(view)
    } else {let mut view=shortcuts()?;if name=="settings_global_shortcut_update"{shortcut_change(a)?;if a["expectedRevision"]!=view["revision"]{return Err("Global shortcuts changed; read them again".into());}view["change"]=json!({"id":a["id"],"keys":a["keys"],"effect":if a["id"]=="openClaudeTerminal"{"Pressing this key can create a Claude terminal under normal app permissions"}else{"Pressing this key toggles the app overlay"}});}Ok(view)}
}
fn rename_held(file:&File,name:&std::ffi::OsStr)->Result<(),String>{
    use std::os::windows::{ffi::OsStrExt,io::AsRawHandle};use windows::Win32::Storage::FileSystem::FILE_RENAME_INFO;
    #[repr(C)]struct IoStatus{status:usize,information:usize}
    #[link(name="ntdll")]unsafe extern "system"{fn NtSetInformationFile(file:*mut std::ffi::c_void,status:*mut IoStatus,information:*const std::ffi::c_void,length:u32,class:u32)->i32;}
    let name:Vec<u16>=name.encode_wide().collect();let size=std::mem::size_of::<FILE_RENAME_INFO>()+name.len()*2;let mut buf=vec![0usize;size.div_ceil(std::mem::size_of::<usize>())];
    let status=unsafe{let p=buf.as_mut_ptr().cast::<FILE_RENAME_INFO>();std::ptr::write(p,FILE_RENAME_INFO::default());(*p).Anonymous.ReplaceIfExists=false;(*p).FileNameLength=(name.len()*2)as u32;std::ptr::copy_nonoverlapping(name.as_ptr(),(*p).FileName.as_mut_ptr(),name.len());let mut io=IoStatus{status:0,information:0};NtSetInformationFile(file.as_raw_handle(),&mut io,p.cast(),size as u32,10)};
    if status<0{Err("Global Git publication destination changed or is busy".into())}else{Ok(())}
}
fn delete_held(file:&File)->Result<(),String>{
    use std::os::windows::io::AsRawHandle;use windows::Win32::{Foundation::HANDLE,Storage::FileSystem::{SetFileInformationByHandle,FileDispositionInfo,FILE_DISPOSITION_INFO}};
    let info=FILE_DISPOSITION_INFO{DeleteFile:true.into()};unsafe{SetFileInformationByHandle(HANDLE(file.as_raw_handle()),FileDispositionInfo,&info as *const _ as *const std::ffi::c_void,std::mem::size_of_val(&info)as u32)}.map_err(|_|"Global Git recovery file remains; inspect its named location".into())
}
fn publish_at(path:&Path,expected:&str,next:&[u8])->Result<Value,String>{
    use std::os::windows::fs::OpenOptionsExt;
    let parent=path.parent().ok_or("Git config parent unavailable")?;let _parents=crate::automation_browser::lock_directory(parent)?;
    let lock=path.with_file_name(format!("{}.lock",path.file_name().unwrap().to_string_lossy()));
    let mut stage=OpenOptions::new().write(true).read(true).access_mode(0x80000000|0x40000000|0x00010000).share_mode(0).create_new(true).open(&lock).map_err(|_|"Git config is locked by another action; nothing was changed")?;
    let work=(||{let mut original=open_config(path,true)?;let exists=original.is_some();let bytes=config_bytes(&mut original)?;if config_revision(&bytes,exists)!=expected{return Err("Global Git config changed after review; nothing was changed".into());}
        stage.write_all(next).and_then(|_|stage.sync_all()).map_err(|_|"Cannot stage global Git preferences")?;
        let recovery=parent.join(format!(".gitconfig.spale-recovery-{}",crate::core::new_uuid()));
        if let Some(original)=original.as_ref(){rename_held(original,recovery.file_name().ok_or("Invalid recovery name")?)?;}
        if let Err(error)=rename_held(&stage,path.file_name().ok_or("Invalid config name")?) {if let Some(original)=original.as_ref(){if rename_held(original,path.file_name().ok_or("Invalid config name")?).is_err(){return Err(format!("{error}; original config is preserved at {}",recovery.display()));}}return Err(error);}
        let recovery_retained=if let Some(original)=original.as_ref(){delete_held(original).is_err()}else{false};
        Ok(json!({"updated":true,"path":path,"revision":config_revision(next,true),"recoveryPath":if recovery_retained{Some(recovery)}else{None},"scope":"OS-user global Git preferences"}))})();
    if work.is_err(){let _=delete_held(&stage);}work
}
pub fn execute(app:&tauri::AppHandle,name:&str,a:&Value,review:&Value)->Result<Value,String>{
    let _serial=serial().lock().unwrap();let current=preflight(name,a)?;if &current!=review{return Err("Global preferences changed after native review".into());}
    match name {
        "settings_global_git"|"settings_global_shortcuts"=>Ok(current),
        "settings_global_git_update"=>{let path=git_target()?;let exe=git_executable()?;let (captured,bytes)=git_view_at(&path,&exe)?;if captured["revision"]!=a["expectedRevision"]{return Err("Global Git preferences changed while preparing the update".into());}let next=append_values(&bytes,changes(a)?)?;publish_at(&path,field(a,"expectedRevision")?,&next)},
        "settings_global_shortcut_update"=>{use tauri::Manager;let uid=review["profileId"].as_i64();let saved=crate::core::read_settings(uid);let expected=saved.get("shortcutMap").cloned().unwrap_or_else(||json!({}));if shortcut_view(uid,&saved)?["revision"]!=review["revision"]{return Err("Global shortcuts changed before registration".into());}let events=app.state::<std::sync::Arc<crate::Events>>().inner().clone();crate::shortcuts::automation_set(app,field(a,"id")?,field(a,"keys")?,uid,&expected,move|name,payload|events.emit(name,payload))},
        _=>Err("Unknown global preference operation".into()),
    }
}

#[cfg(test)]mod tests{
    use super::*;
    #[test]fn automation_global_preferences_reject_execution_and_invalid_values(){for (key,value) in [("core.sshCommand","calc"),("credential.helper","!calc"),("user.name","a\n[alias]"),("user.email","bad"),("pull.rebase","--exec calc"),("init.defaultBranch","../bad")]{assert!(changes(&json!({"values":{key:value}})).is_err());}assert!(changes(&json!({"values":{"user.name":"Fixture Person","user.email":"fixture@example.invalid","init.defaultBranch":"main","pull.rebase":"false","push.default":"simple","core.autocrlf":"input"}})).is_ok());}
    #[test]fn automation_global_config_projection_never_reads_includes_or_returns_unknown_values(){let exe=git_executable().unwrap();let bytes=b"[user]\nname = Fixture\nemail = fixture@example.invalid\n[credential]\nhelper = !DO_NOT_RUN\n[include]\npath = DOES_NOT_EXIST\n[http]\nextraHeader = secret-header\n";let values=config_values(&exe,bytes).unwrap();assert_eq!(values["user.name"],"Fixture");assert!(!values.to_string().contains("secret"));assert!(!values.to_string().contains("DO_NOT_RUN"));let a=json!({"values":{"user.name":"New \\\"Name","push.default":"simple"}});let next=append_values(bytes,changes(&a).unwrap()).unwrap();assert!(next.starts_with(bytes));let view=config_values(&exe,&next).unwrap();assert_eq!(view["user.name"],a["values"]["user.name"]);assert_eq!(view["push.default"],"simple");assert_eq!(view["user.email"],"fixture@example.invalid");}
    #[test]fn automation_global_shortcuts_are_finite_account_bound_and_can_disable(){let a=shortcut_view(Some(1),&json!({"shortcutMap":{"openClaudeTerminal":"Ctrl+Shift+C","unknown":"secret"}})).unwrap();let b=shortcut_view(Some(2),&json!({"shortcutMap":{"openClaudeTerminal":"Ctrl+Shift+C"}})).unwrap();assert_ne!(a["revision"],b["revision"]);assert!(!a.to_string().contains("secret"));for (id,keys) in [("unknown","Ctrl+A"),("openClaudeTerminal","Ctrl+A+B"),("toggleOverlay","Ctrl+A\n")]{assert!(shortcut_change(&json!({"id":id,"keys":keys})).is_err());}assert!(shortcut_change(&json!({"id":"toggleOverlay","keys":""})).is_ok());}
    #[test]fn automation_global_config_publication_is_exact_and_preserves_concurrent_work(){let root=std::env::temp_dir().join(format!("spale-global-config-{}",crate::core::new_uuid()));fs::create_dir(&root).unwrap();let path=root.join("fixture.gitconfig");let before=b"[user]\nname = Before\n[credential]\nhelper = secret-fixture\n";fs::write(&path,before).unwrap();assert!(publish_at(&path,"stale",b"changed").is_err());assert_eq!(fs::read(&path).unwrap(),before);let a=json!({"values":{"user.name":"After"}});let next=append_values(before,changes(&a).unwrap()).unwrap();let result=publish_at(&path,&config_revision(before,true),&next).unwrap();assert_eq!(result["updated"],true);assert_eq!(fs::read(&path).unwrap(),next);assert_eq!(fs::read_dir(&root).unwrap().count(),1);fs::write(path.with_file_name("fixture.gitconfig.lock"),b"other task").unwrap();assert!(publish_at(&path,&config_revision(&next,true),b"bad").is_err());assert_eq!(fs::read(&path).unwrap(),next);fs::remove_dir_all(root).unwrap();}
}
