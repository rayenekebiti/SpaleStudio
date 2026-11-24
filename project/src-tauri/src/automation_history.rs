use rusqlite::{params, Connection, OpenFlags, OptionalExtension};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{fs::{self, File, OpenOptions}, io::Read, path::{Path, PathBuf}};

const LOG_BYTES: u64 = 8 * 1024 * 1024;
const PAGE_BYTES: usize = 128 * 1024;
pub fn handles(name: &str) -> bool {
    matches!(name, "studio_history_list" | "studio_history_read" | "studio_history_rename" | "studio_history_forget"
        | "agent_log_list" | "agent_log_read" | "agent_log_delete" | "agent_log_clear" | "history_resume_plan" | "history_resume"
        | "provider_history_sources" | "provider_history_source_plan" | "provider_history_source_read")
}
pub fn resume_target(input:&Value,root:&str)->Result<Value,String>{
    let source=field(input,"source")?;
    let mut out=if source=="provider"{
        crate::provider_history::automation::snapshot(field(input,"provider")?,field(input,"id")?)?
    }else if source=="studio"{
        let id=archive_id(input)?;let path=database();let _parents=parents(path.parent().ok_or("History folder unavailable")?)?;let _file=storage_file(&path)?;let conn=db(&path,false)?;
        let original=history(&conn,id)?;scope(&original,root)?;
        let key=input["historyKey"].as_str().map(str::to_owned).unwrap_or_else(||format!("legacy-{id}"));
        let lineage=crate::terminal_continuity::automation_resume_target(&key,id)?;
        let archives=lineage["archiveIds"].as_array().filter(|v|!v.is_empty()&&v.len()<=64&&v.iter().any(|a|a==id)).ok_or("Selected archive does not belong to this bounded lineage.")?;
        let latest=field(&lineage,"latestArchiveId")?;let mut revisions=Vec::new();
        for archive in archives{
            let archive=archive.as_str().filter(|a|crate::session_history::valid_id(a)).ok_or("Invalid saved archive")?;
            let row=history(&conn,archive)?;scope(&row,root)?;let _guard=archive_guard(archive)?;
            if crate::terminal_archive::status(archive)?["writerActive"]==true{return Err("This saved conversation still has a live terminal. Focus it instead.".into());}
            revisions.push(json!({"id":archive,"revision":revision(&row)}));
        }
        let provider=field(&lineage,"provider")?;let native=field(&lineage,"nativeSessionId")?;
        crate::terminal_continuity::validate_resume_target(&key,Some(latest),provider,native)?;
        let mut target=crate::provider_history::automation::snapshot(provider,native)?;scope(&target,root)?;
        if crate::core::real_resolve_public(field(&lineage,"cwd")?)!=crate::core::real_resolve_public(field(&target,"cwd")?){return Err("Saved terminal and provider conversation folders differ; reconnect explicitly in the app.".into());}
        target["historyKey"]=json!(key);target["archiveId"]=json!(latest);target["archiveIds"]=json!(archives);target["catalogueRevision"]=json!(revision(&json!({"lineage":lineage,"records":revisions})));target
    }else{return Err("Choose Studio or provider history.".into());};
    scope(&out,root)?;out["source"]=json!(source);out["id"]=input["id"].clone();out["permissions"]=json!("normal");out["revision"]=json!(revision(&out));Ok(out)
}
pub fn shell_target(input:&Value,root:&str)->Result<Value,String>{
    let fallback=field(input,"id")?;if !crate::session_history::valid_id(fallback){return Err("Invalid saved shell archive.".into());}
    let key=input["historyKey"].as_str().map(str::to_owned).unwrap_or_else(||format!("legacy-{fallback}"));
    let lineage=crate::terminal_continuity::automation_resume_target(&key,fallback)?;
    let archives=lineage["archiveIds"].as_array().filter(|v|!v.is_empty()&&v.len()<=64&&v.iter().any(|a|a==fallback)).ok_or("Saved shell has no bounded matching lineage.")?;
    scope(&lineage,root)?;let path=database();let _parents=parents(path.parent().ok_or("History folder unavailable")?)?;let _file=storage_file(&path)?;let conn=db(&path,false)?;let mut revisions=Vec::new();
    for id in archives{let id=id.as_str().ok_or("Invalid saved archive")?;let row=history(&conn,id)?;scope(&row,root)?;let _archive=archive_guard(id)?;
        if crate::terminal_archive::status(id)?["writerActive"]==true{return Err("Saved shell still has a live owner; focus that Space instead.".into());}revisions.push(json!({"id":id,"revision":revision(&row)}));}
    Ok(json!({"cwd":lineage["cwd"],"historyKey":key,"archiveId":lineage["latestArchiveId"],"archiveIds":archives,"revision":revision(&json!({"lineage":lineage,"records":revisions}))}))
}
fn field<'a>(input: &'a Value, key: &str) -> Result<&'a str, String> {
    input[key].as_str().filter(|s| !s.is_empty()).ok_or_else(|| format!("Missing history {key}"))
}
fn digest(bytes: &[u8]) -> String { Sha256::digest(bytes).iter().map(|b| format!("{b:02x}")).collect() }
fn revision(value: &Value) -> String { digest(&serde_json::to_vec(value).unwrap()) }
fn expected(input: &Value, actual: &str) -> Result<(), String> {
    if input["expectedRevision"].as_str() == Some(actual) { Ok(()) } else { Err("History changed; read it again before requesting approval.".into()) }
}
fn no_links(path: &Path) -> bool {
    path.ancestors().all(|p| fs::symlink_metadata(p).is_ok_and(|m| {
        #[cfg(windows)] { use std::os::windows::fs::MetadataExt; !m.file_type().is_symlink() && m.file_attributes() & 0x400 == 0 }
        #[cfg(not(windows))] { !m.file_type().is_symlink() }
    }))
}
fn parents(path: &Path) -> Result<Vec<File>, String> {
    if !no_links(path) { return Err("Linked or missing history storage is not supported.".into()); }
    crate::automation_browser::lock_directory(path)
}
fn database() -> PathBuf { crate::core::user_data_path().join("agent-session-history.sqlite") }
fn db(path: &Path, write: bool) -> Result<Connection, String> {
    if !no_links(path) { return Err("Studio history is unavailable or linked. Open the History panel to initialize it.".into()); }
    let conn = Connection::open_with_flags(path, if write { OpenFlags::SQLITE_OPEN_READ_WRITE } else { OpenFlags::SQLITE_OPEN_READ_ONLY }).map_err(|_| "Studio history could not be opened.")?;
    conn.busy_timeout(std::time::Duration::from_secs(3)).map_err(|e| e.to_string())?;
    conn.execute_batch("PRAGMA cache_size=-1024; PRAGMA mmap_size=0; PRAGMA temp_store=FILE;").map_err(|e| e.to_string())?;
    Ok(conn)
}
fn storage_file(path:&Path)->Result<File,String>{
    if !no_links(path){return Err("Linked history storage is not supported.".into());}
    let mut options=OpenOptions::new();options.read(true);
    #[cfg(windows)]{use std::os::windows::fs::OpenOptionsExt;options.share_mode(3).custom_flags(0x00200000);}
    let file=options.open(path).map_err(|_|"History storage is unavailable.")?;
    #[cfg(windows)]{
        use std::os::windows::io::AsRawHandle;
        use windows::Win32::{Foundation::HANDLE,Storage::FileSystem::{GetFileInformationByHandle,BY_HANDLE_FILE_INFORMATION}};
        let mut info=BY_HANDLE_FILE_INFORMATION::default();
        if unsafe{GetFileInformationByHandle(HANDLE(file.as_raw_handle()),&mut info)}.is_err()||info.nNumberOfLinks!=1||!no_links(path){return Err("Linked history storage is not supported.".into());}
    }
    Ok(file)
}
fn archive_guard(id:&str)->Result<(Vec<File>,File),String>{
    let dir=crate::core::user_data_path().join("terminal-history");
    let parents=parents(&dir)?;let file=storage_file(&dir.join(format!("{id}.jsonl")))?;Ok((parents,file))
}
fn archive_id(input: &Value) -> Result<&str, String> {
    let id = field(input, "id")?;
    if crate::session_history::valid_id(id) { Ok(id) } else { Err("Invalid Studio history identity.".into()) }
}
const COLS: &str = "id,session_id,provider,title,cwd,created_at,updated_at,mode,native_id,title_custom,task_titled,draft,draft_rev";
fn history_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<Value> {
    let draft: Option<Vec<u8>> = row.get(11)?;
    Ok(json!({"id":row.get::<_,String>(0)?,"sessionId":row.get::<_,String>(1)?,"provider":row.get::<_,String>(2)?,
        "title":row.get::<_,String>(3)?,"cwd":row.get::<_,String>(4)?,"createdAt":row.get::<_,i64>(5)?,"updatedAt":row.get::<_,i64>(6)?,
        "mode":row.get::<_,String>(7)?,"nativeSessionId":row.get::<_,Option<String>>(8)?,"titleCustom":row.get::<_,i64>(9)?,
        "taskTitled":row.get::<_,i64>(10)?,"draftDigest":draft.map(|bytes|digest(&bytes)),"draftRevision":row.get::<_,i64>(12)?}))
}
fn history(conn: &Connection, id: &str) -> Result<Value, String> {
    if conn.is_autocommit(){let tx=conn.unchecked_transaction().map_err(|e|e.to_string())?;return history_snapshot(&tx,id);}
    history_snapshot(conn,id)
}
fn history_snapshot(conn: &Connection, id: &str) -> Result<Value, String> {
    let bytes:Option<i64>=conn.query_row("SELECT length(id)+length(session_id)+length(provider)+length(title)+length(cwd)+length(mode)+coalesce(length(native_id),0)+coalesce(length(draft),0) FROM sessions WHERE id=?1",[id],|r|r.get(0)).optional().map_err(|e|e.to_string())?;
    if bytes.is_some_and(|n|n>128*1024){return Err("Studio history metadata exceeds the bounded review limit.".into());}
    let (count,bytes):(i64,i64)=conn.query_row("SELECT count(*),coalesce(sum(n),0) FROM (SELECT length(request)+length(digest)+coalesce(length(payload),0)+64 AS n FROM input_requests WHERE archive=?1 LIMIT 1001)",[id],|r|Ok((r.get(0)?,r.get(1)?))).map_err(|e|e.to_string())?;
    if count>1000||bytes>2*1024*1024{return Err("History request state exceeds the review limit; use the app.".into());}
    let mut value = conn.query_row(&format!("SELECT {COLS} FROM sessions WHERE id=?1"), [id], history_row).optional().map_err(|e| e.to_string())?.ok_or("Session is not in Studio history.")?;
    let mut stmt = conn.prepare("SELECT request,hex(digest),acknowledged,hex(payload) FROM input_requests WHERE archive=?1 ORDER BY request LIMIT 1001").map_err(|e| e.to_string())?;
    let rows = stmt.query_map([id], |r| Ok(json!([r.get::<_,String>(0)?,r.get::<_,String>(1)?,r.get::<_,i64>(2)?,r.get::<_,String>(3)?]))).map_err(|e|e.to_string())?.collect::<Result<Vec<_>,_>>().map_err(|e|e.to_string())?;
    if rows.len()>1000 || serde_json::to_vec(&rows).unwrap().len()>4*1024*1024 {return Err("History request state exceeds the review limit; use the app.".into());}
    value["requestDigest"] = json!(revision(&json!(rows)));
    Ok(value)
}
fn public_history(value: &Value) -> Value {
    let mut out = value.clone();
    for key in ["nativeSessionId","titleCustom","taskTitled","draftDigest","draftRevision","requestDigest"] {out.as_object_mut().unwrap().remove(key);}
    out["revision"] = json!(revision(value)); out
}
type ScopeCheck=fn(&str,&str)->Result<(),String>;
fn scope(entry: &Value, root: &str) -> Result<(), String> { crate::automation::check_path(field(entry, "cwd")?, root) }
fn history_list_at(path: &Path, input: &Value, root: &str) -> Result<Value, String> {
    history_list_checked(path,input,root,crate::automation::check_path)
}
fn history_list_checked(path: &Path, input: &Value, root: &str,check:ScopeCheck) -> Result<Value, String> {
    let cwd = field(input, "path")?; check(cwd,root)?;
    if !path.exists() {return Ok(json!({"entries":[],"more":false,"nextBefore":null,"initialized":false}));}
    let _parents=parents(path.parent().ok_or("History folder unavailable")?)?;
    let _file=storage_file(path)?;
    let conn=db(path,false)?;
    let before=input["before"].as_i64().unwrap_or(i64::MAX);
    let limit=input["limit"].as_u64().unwrap_or(30).clamp(1,60) as usize;
    let search=input["search"].as_str().unwrap_or(""); if search.len()>256 {return Err("History search is too long.".into());}
    let mut stmt=conn.prepare(r"SELECT substr(id,1,121),seq FROM sessions WHERE seq<?1 AND replace(cwd,'\','/')=?2 COLLATE NOCASE AND (?3='' OR instr(lower(title || ' ' || provider || ' ' || cwd),lower(?3))>0) ORDER BY seq DESC LIMIT ?4").map_err(|e|e.to_string())?;
    let rows=stmt.query_map(params![before,cwd.replace('\\',"/"),search,limit as i64+1],|r|Ok((r.get::<_,String>(0)?,r.get::<_,i64>(1)?))).map_err(|e|e.to_string())?.collect::<Result<Vec<_>,_>>().map_err(|e|e.to_string())?;
    let mut entries=Vec::new();let mut bytes=0;let mut cursor=None;let mut more=false;
    for (id,seq) in rows {
        if entries.len()>=limit {more=true;break;}
        if !crate::session_history::valid_id(&id){return Err("Studio history contains an invalid identity.".into());}
        let raw=history(&conn,&id)?;check(field(&raw,"cwd")?,root)?;let item=public_history(&raw);let n=item.to_string().len();
        if bytes+n>PAGE_BYTES {more=true;break;} bytes+=n;cursor=Some(seq);entries.push(item);
    }
    Ok(json!({"entries":entries,"more":more,"nextBefore":cursor,"initialized":true,"searchFields":["title","provider","cwd"]}))
}
fn history_change_at(path:&Path,name:&str,input:&Value,root:&str)->Result<Value,String>{
    history_change_checked(path,name,input,root,crate::automation::check_path,|id|{
        let _archive=archive_guard(id)?;crate::terminal_archive::status(id)
    })
}
fn history_change_checked(path:&Path,name:&str,input:&Value,root:&str,check:ScopeCheck,status:fn(&str)->Result<Value,String>)->Result<Value,String>{
    let id=archive_id(input)?;let _parents=parents(path.parent().ok_or("History folder unavailable")?)?;
    let _file=storage_file(path)?;
    let mut conn=db(path,true)?;let tx=conn.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate).map_err(|e|e.to_string())?;
    let row=history(&tx,id)?;check(field(&row,"cwd")?,root)?;expected(input,&revision(&row))?;
    if name=="studio_history_rename" {
        let title=field(input,"title")?;if title.len()>160 || title.trim()!=title || title.chars().any(char::is_control) {return Err("Use a nonempty title up to 160 bytes without controls or surrounding whitespace.".into());}
        tx.execute("UPDATE sessions SET title=?2,title_custom=1,updated_at=?3 WHERE id=?1",params![id,title,crate::core::now_ms()]).map_err(|e|e.to_string())?;
        let value=public_history(&history(&tx,id)?);tx.commit().map_err(|e|e.to_string())?;Ok(value)
    } else if name=="studio_history_forget" {
        let status=status(id)?;
        if status["closed"]!=true {return Err("A live terminal still owns this history. Stop it explicitly in the app first.".into());}
        tx.execute("DELETE FROM input_requests WHERE archive=?1",[id]).map_err(|e|e.to_string())?;
        tx.execute("DELETE FROM sessions WHERE id=?1",[id]).map_err(|e|e.to_string())?;
        tx.commit().map_err(|e|e.to_string())?;Ok(json!({"forgotten":true,"id":id,"archiveDeleted":false,"providerHistoryDeleted":false}))
    } else {Err("Unknown Studio history change.".into())}
}

fn log_name(input:&Value)->Result<&str,String>{
    let name=field(input,"id")?;
    if name.len()>240 || !name.ends_with(".jsonl") || name.starts_with('.') || !name.bytes().all(|b|b.is_ascii_alphanumeric()||matches!(b,b'-'|b'_'|b'.')) {return Err("Choose an exact input-log identity returned by agent_log_list.".into());}Ok(name)
}
struct Log { file:File, meta:Value, entries:Vec<Value>, revision:String }
fn log_at(dir:&Path,name:&str,root:&str,deleting:bool)->Result<Log,String>{
    log_at_checked(dir,name,root,deleting,crate::automation::check_path)
}
fn log_at_checked(dir:&Path,name:&str,root:&str,deleting:bool,check:ScopeCheck)->Result<Log,String>{
    log_name(&json!({"id":name}))?;
    let path=dir.join(name);if !no_links(&path){return Err("Linked or missing logs are not supported.".into());}
    let mut options=OpenOptions::new();options.read(true);
    #[cfg(windows)] {use std::os::windows::fs::OpenOptionsExt;options.share_mode(0).custom_flags(0x00200000);if deleting {options.access_mode(0x80000000|0x00010000);}}
    let mut file=options.open(&path).map_err(|_|"Log is busy or unavailable; no log was removed.")?;
    #[cfg(windows)] {
        use std::os::windows::io::AsRawHandle;
        use windows::Win32::{Foundation::HANDLE,Storage::FileSystem::{GetFileInformationByHandle,BY_HANDLE_FILE_INFORMATION}};
        let mut info=BY_HANDLE_FILE_INFORMATION::default();
        if unsafe{GetFileInformationByHandle(HANDLE(file.as_raw_handle()),&mut info)}.is_err()||info.nNumberOfLinks!=1||!no_links(&path){return Err("Linked input logs are not supported.".into());}
    }
    let mut bytes=Vec::new();(&mut file).take(LOG_BYTES+1).read_to_end(&mut bytes).map_err(|_|"Log could not be read.")?;
    if bytes.len() as u64>LOG_BYTES {return Err("Input log exceeds the 8 MiB automation limit; use the app.".into());}
    let text=std::str::from_utf8(&bytes).map_err(|_|"Input log is not UTF-8.")?;
    let mut header=None;let mut entries=Vec::new();
    for line in text.lines().filter(|s|!s.trim().is_empty()){
        let obj:Value=serde_json::from_str(line).map_err(|_|"Input log contains an invalid record.")?;
        if !obj["__meta__"].is_null(){if header.is_some()||!entries.is_empty(){return Err("Input log has ambiguous ownership metadata.".into());}header=Some(obj);}
        else if let Some(text)=obj["text"].as_str(){entries.push(json!({"text":text,"ts":obj["ts"].as_i64(),"kind":obj["kind"].as_str().map(|s|s.chars().take(32).collect::<String>())}));}
    }
    let header=header.ok_or("Input log has no ownership metadata.")?;check(field(&header,"cwd")?,root)?;
    let meta=json!({"id":name,"agentLabel":header["agentLabel"].as_str().map(|s|s.chars().take(160).collect::<String>()),"cwd":header["cwd"],"createdAt":header["createdAt"].as_i64(),"entryCount":entries.len(),"sizeBytes":bytes.len()});
    Ok(Log{file,meta,entries,revision:digest(&bytes)})
}
fn log_metadata(log:&Log)->Value {let mut value=log.meta.clone();value["revision"]=json!(log.revision);value}
fn log_list_at(dir:&Path,input:&Value,root:&str)->Result<Value,String>{
    if !dir.exists(){return Ok(json!({"entries":[],"more":false,"nextAfter":null}));}
    let _parents=parents(dir)?;let after=input["after"].as_str().unwrap_or("");
    let limit=input["limit"].as_u64().unwrap_or(30).clamp(1,60) as usize;
    let mut names=Vec::new();let mut count=0;
    for row in fs::read_dir(dir).map_err(|_|"Input logs unavailable.")? {count+=1;if count>2000{return Err("More than 2000 files in input logs; use the app to manage them.".into());}let row=row.map_err(|_|"Input logs changed.")?;if let Some(name)=row.file_name().to_str(){if log_name(&json!({"id":name})).is_ok()&&name>after{names.push(name.to_owned());}}}
    names.sort();let mut entries=Vec::new();let mut next=None;let mut inspected=0;let mut skipped=0;let mut more=false;let mut scanned=0;
    for name in names {let size=fs::symlink_metadata(dir.join(&name)).map(|m|m.len().min(LOG_BYTES)).unwrap_or(0);if entries.len()>=limit||inspected>=100||scanned+size>32*1024*1024{more=true;break;}scanned+=size;inspected+=1;next=Some(name.clone());
        match log_at(dir,&name,root,false){Ok(log)=>entries.push(log_metadata(&log)),Err(_)=>skipped+=1}
    }
    Ok(json!({"entries":entries,"more":more,"nextAfter":next,"skipped":skipped,"scope":"current OS profile, records inside approved project root"}))
}
fn delete_log(log:Log)->Result<(),String>{
    #[cfg(windows)] {
        use std::os::windows::io::AsRawHandle;
        use windows::Win32::{Foundation::HANDLE,Storage::FileSystem::{SetFileInformationByHandle,FileDispositionInfo,FILE_DISPOSITION_INFO}};
        let disposition=FILE_DISPOSITION_INFO{DeleteFile:true.into()};
        unsafe{SetFileInformationByHandle(HANDLE(log.file.as_raw_handle()),FileDispositionInfo,&disposition as *const _ as *const std::ffi::c_void,std::mem::size_of_val(&disposition) as u32)}.map_err(|_|"Input log was kept because deletion was refused.")?;Ok(())
    }
    #[cfg(not(windows))] {let _=log;Err("Safe input log deletion requires the Windows build.".into())}
}
fn log_targets(input:&Value)->Result<Vec<&Value>,String>{
    let targets=input["targets"].as_array().filter(|v|!v.is_empty()&&v.len()<=20).ok_or("Clear requires 1–20 exact reviewed log identities; profile-wide clearing is not exposed.")?;
    let mut seen=std::collections::HashSet::new();for target in targets{let id=log_name(target)?;if !seen.insert(id){return Err("Duplicate input log identity.".into());}}Ok(targets.iter().collect())
}
pub fn preflight(name:&str,input:&Value,root:&str)->Result<Value,String>{
    if !handles(name){return Err("Unsupported history operation.".into());}
    if name=="provider_history_sources"{return Ok(json!({"scope":"OS-profile provider history metadata across projects","provider":input["provider"],"offset":input["offset"],"limit":input["limit"],"transcriptBodies":false,"launches":false}));}
    if matches!(name,"provider_history_source_plan"|"provider_history_source_read"){
        let mut target=crate::provider_history::automation::snapshot(field(input,"provider")?,field(input,"id")?)?;
        if name=="provider_history_source_read"{expected(input,field(&target,"contentRevision")?)?;}
        target["scope"]=json!("one selected OS-profile transcript; may contain private content outside this project");target["launches"]=json!(false);target["widensProjectGrant"]=json!(false);return Ok(target);
    }
    if matches!(name,"history_resume_plan"|"history_resume"){
        let target=resume_target(input,root)?;if name=="history_resume"{expected(input,field(&target,"revision")?)?;}return Ok(target);
    }
    if name=="studio_history_list"{crate::automation::check_path(field(input,"path")?,root)?;return Ok(json!({"path":input["path"],"scope":"Studio history metadata only"}));}
    if name.starts_with("studio_history_"){
        let path=database();let _parents=parents(path.parent().ok_or("History folder unavailable")?)?;let _file=storage_file(&path)?;let conn=db(&path,false)?;
        let row=history(&conn,archive_id(input)?)?;scope(&row,root)?;
        if matches!(name,"studio_history_rename"|"studio_history_forget"){expected(input,&revision(&row))?;}
        return Ok(json!({"entry":public_history(&row),"archiveDeleted":false,"draftsExposed":false}));
    }
    let dir=crate::agent::log_dir();
    if name=="agent_log_list"{return Ok(json!({"scope":"current OS profile, approved project cwd only"}));}
    let _parents=parents(&dir)?;
    let targets=if name=="agent_log_clear"{log_targets(input)?}else{vec![input]};
    let mut review=Vec::new();
    for target in targets{let log=log_at(&dir,log_name(target)?,root,false)?;if name!="agent_log_read"{expected(target,&log.revision)?;}review.push(log_metadata(&log));}
    Ok(json!({"logs":review,"profileWideClear":false}))
}
pub fn execute(name:&str,input:&Value,root:&str)->Result<Value,String>{
    match name {
        "provider_history_sources"=>{let mut result=crate::provider_history::list(input)?;result["scope"]=json!("OS-profile provider history metadata across projects; titles may contain private user text");Ok(result)},
        "provider_history_source_plan"=>preflight(name,input,root),
        "provider_history_source_read"=>crate::provider_history::automation::selected_page(input),
        "history_resume_plan"|"history_resume"=>{let target=resume_target(input,root)?;if name=="history_resume"{expected(input,field(&target,"revision")?)?;}Ok(target)},
        "studio_history_list"=>history_list_at(&database(),input,root),
        "studio_history_rename"|"studio_history_forget"=>history_change_at(&database(),name,input,root),
        "studio_history_read"=>{
            let path=database();let _parents=parents(path.parent().ok_or("History folder unavailable")?)?;let _file=storage_file(&path)?;let conn=db(&path,false)?;
            let row=history(&conn,archive_id(input)?)?;scope(&row,root)?;
            let _archive=archive_guard(archive_id(input)?)?;
            let max=input["maxBytes"].as_u64().unwrap_or(65536).clamp(1024,PAGE_BYTES as u64) as usize;
            let mut page=if input["tail"]==true{crate::terminal_archive::read_tail(archive_id(input)?,input["before"].as_u64(),max)?}else{crate::terminal_archive::read(archive_id(input)?,input["cursor"].as_u64().unwrap_or(0),max)?};
            page["entry"]=public_history(&row);page["draftsExposed"]=json!(false);Ok(page)
        },
        "agent_log_list"=>log_list_at(&crate::agent::log_dir(),input,root),
        "agent_log_read"=>{
            let dir=crate::agent::log_dir();let _parents=parents(&dir)?;let log=log_at(&dir,log_name(input)?,root,false)?;
            let offset=input["offset"].as_u64().unwrap_or(0) as usize;let limit=input["limit"].as_u64().unwrap_or(50).clamp(1,100) as usize;
            let query=input["search"].as_str().unwrap_or("").to_lowercase();if query.len()>256{return Err("Input log search is too long.".into());}
            let mut entries=Vec::new();let mut bytes=0;let mut next=offset;
            for (i,entry) in log.entries.iter().enumerate().skip(offset){
                if entries.len()>=limit{break;}let n=entry.to_string().len();if entry["text"].as_str().unwrap_or("").to_lowercase().contains(&query){if bytes+n>PAGE_BYTES{if entries.is_empty(){return Err("One input entry exceeds the 128 KiB read limit; use the app.".into());}break;}bytes+=n;entries.push(json!({"index":i,"entry":entry}));}next=i+1;
            }
            Ok(json!({"meta":log_metadata(&log),"entries":entries,"nextOffset":next,"more":next<log.entries.len()}))
        },
        "agent_log_delete"|"agent_log_clear"=>{
            let dir=crate::agent::log_dir();let _parents=parents(&dir)?;
            let targets=if name=="agent_log_clear"{log_targets(input)?}else{vec![input]};
            let mut logs=Vec::new();for target in targets{let log=log_at(&dir,log_name(target)?,root,true)?;expected(target,&log.revision)?;logs.push(log);}
            let mut removed=Vec::new();for log in logs{let id=log.meta["id"].clone();if let Err(error)=delete_log(log){return Err(format!("{error} Already removed: {}. Inspect the remaining list before retrying.",json!(removed)));}removed.push(id);}
            Ok(json!({"removed":removed,"profileWideClear":false}))
        },
        _=>Err("Unsupported history operation.".into())
    }
}

#[cfg(test)] mod tests {
    use super::*;
    struct Fixture{root:PathBuf,path:PathBuf}
    impl Fixture{
        fn new()->Self{
            let root=std::env::temp_dir().join(format!("spale-automation-history-{}",crate::core::new_uuid()));fs::create_dir(&root).unwrap();
            let path=root.join("history.sqlite");let conn=Connection::open(&path).unwrap();
            conn.execute_batch("CREATE TABLE sessions(seq INTEGER PRIMARY KEY AUTOINCREMENT,id TEXT UNIQUE,session_id TEXT,provider TEXT,title TEXT,cwd TEXT,created_at INTEGER,updated_at INTEGER,mode TEXT,native_id TEXT,title_custom INTEGER,task_titled INTEGER,draft BLOB,draft_rev INTEGER);CREATE TABLE input_requests(archive TEXT,request TEXT,digest BLOB,acknowledged INTEGER,payload BLOB,PRIMARY KEY(archive,request));").unwrap();
            conn.execute("INSERT INTO sessions VALUES(1,'archive-a','t1','codex','First task',?1,1,1,'gui','private-native',0,0,?2,7)",params![root.to_string_lossy(),b"sealed-private-draft".as_slice()]).unwrap();
            conn.execute("INSERT INTO input_requests VALUES('archive-a','request-a',?1,1,?2)",params![b"digest".as_slice(),b"sealed-private-input".as_slice()]).unwrap();
            Self{root,path}
        }
        fn root(&self)->&str{self.root.to_str().unwrap()}
        fn read(&self)->Value{history(&db(&self.path,false).unwrap(),"archive-a").unwrap()}
    }
    impl Drop for Fixture{fn drop(&mut self){let root=self.root.canonicalize().unwrap();let temp=std::env::temp_dir().canonicalize().unwrap();assert!(root.starts_with(temp)&&root.file_name().unwrap().to_string_lossy().starts_with("spale-automation-history-"));fs::remove_dir_all(root).unwrap();}}
    fn test_scope(path:&str,root:&str)->Result<(),String>{
        if Path::new(path).is_absolute()&&crate::core::contains_public(&crate::core::real_resolve_public(root),&crate::core::real_resolve_public(path)){Ok(())}else{Err("Outside test project scope".into())}
    }
    fn closed(_: &str)->Result<Value,String>{Ok(json!({"closed":true}))}
    fn live(_: &str)->Result<Value,String>{Ok(json!({"closed":false}))}
    fn write_log(f:&Fixture,name:&str,cwd:&str){fs::write(f.root.join(name),format!("{}\n{}\n",json!({"__meta__":true,"id":"old-runtime-id","cwd":cwd,"agentLabel":"Builder","createdAt":7,"env":{"private":"never expose"}}),json!({"text":"User's task","ts":8,"kind":"paste"}))).unwrap();}

    #[test]fn automation_history_list_search_pages_only_exact_folder_and_hides_drafts(){
        let f=Fixture::new();let conn=db(&f.path,true).unwrap();
        conn.execute("INSERT INTO sessions SELECT 2,'archive-b','t2',provider,'Second task',cwd,2,2,mode,native_id,title_custom,task_titled,draft,draft_rev FROM sessions WHERE id='archive-a'",[]).unwrap();
        let a=history_list_checked(&f.path,&json!({"path":f.root(),"limit":1}),f.root(),test_scope).unwrap();assert_eq!(a["entries"][0]["id"],"archive-b");assert_eq!(a["more"],true);
        let b=history_list_checked(&f.path,&json!({"path":f.root(),"before":a["nextBefore"],"search":"FIRST"}),f.root(),test_scope).unwrap();assert_eq!(b["entries"].as_array().unwrap().len(),1);assert_eq!(b["entries"][0]["id"],"archive-a");
        let text=b.to_string();assert!(!text.contains("private"));assert!(!text.contains("draft"));assert!(!text.contains("nativeSessionId"));
        assert!(history_list_checked(&f.path,&json!({"path":f.root.parent().unwrap().to_string_lossy()}),f.root(),test_scope).is_err());
    }
    #[test]fn automation_history_rename_is_transactional_and_binds_private_state(){
        let f=Fixture::new();let original=f.read();let input=json!({"id":"archive-a","title":"Renamed task","expectedRevision":revision(&original)});
        db(&f.path,true).unwrap().execute("UPDATE sessions SET draft_rev=draft_rev+1 WHERE id='archive-a'",[]).unwrap();
        assert!(history_change_checked(&f.path,"studio_history_rename",&input,f.root(),test_scope,closed).is_err());assert_eq!(f.read()["title"],"First task");
        let mut next=input;next["expectedRevision"]=json!(revision(&f.read()));
        let result=history_change_checked(&f.path,"studio_history_rename",&next,f.root(),test_scope,closed).unwrap();assert_eq!(result["title"],"Renamed task");assert_eq!(f.read()["draftDigest"],original["draftDigest"]);assert_eq!(f.read()["nativeSessionId"],original["nativeSessionId"]);assert_eq!(f.read()["requestDigest"],original["requestDigest"]);
        let before=f.read();let mut stale=next;stale["expectedRevision"]=json!(revision(&before));db(&f.path,true).unwrap().execute("UPDATE input_requests SET payload=x'10' WHERE archive='archive-a'",[]).unwrap();assert!(history_change_checked(&f.path,"studio_history_rename",&stale,f.root(),test_scope,closed).is_err());
    }
    #[test]fn automation_history_forget_refuses_live_and_keeps_archive(){
        let f=Fixture::new();let archive=f.root.join("archive-a.jsonl");fs::write(&archive,b"preserved terminal transcript").unwrap();let input=json!({"id":"archive-a","expectedRevision":revision(&f.read())});
        assert!(history_change_checked(&f.path,"studio_history_forget",&input,f.root(),test_scope,live).is_err());assert_eq!(f.read()["id"],"archive-a");
        let result=history_change_checked(&f.path,"studio_history_forget",&input,f.root(),test_scope,closed).unwrap();assert_eq!(result["archiveDeleted"],false);assert_eq!(fs::read(&archive).unwrap(),b"preserved terminal transcript");
        let conn=db(&f.path,false).unwrap();assert!(history(&conn,"archive-a").is_err());assert_eq!(conn.query_row("SELECT count(*) FROM input_requests",[],|r|r.get::<_,i64>(0)).unwrap(),0);
    }
    #[test]fn automation_history_rejects_oversized_private_blobs_before_materializing(){
        let f=Fixture::new();let conn=db(&f.path,true).unwrap();conn.execute("UPDATE sessions SET draft=zeroblob(131073)",[]).unwrap();assert!(history(&conn,"archive-a").unwrap_err().contains("metadata exceeds"));
        conn.execute("UPDATE sessions SET draft=NULL",[]).unwrap();conn.execute("UPDATE input_requests SET payload=zeroblob(2097153)",[]).unwrap();assert!(history(&conn,"archive-a").unwrap_err().contains("request state exceeds"));
    }
    #[cfg(windows)]#[test]fn automation_history_log_delete_is_exact_revision_no_clobber_and_refuses_busy_links(){
        let f=Fixture::new();write_log(&f,"one.jsonl",f.root());write_log(&f,"neighbor.jsonl",f.root());
        {let log=log_at_checked(&f.root,"one.jsonl",f.root(),true,test_scope).unwrap();assert!(expected(&json!({"expectedRevision":"stale"}),&log.revision).is_err());assert!(!log_metadata(&log).to_string().contains("never expose"));}
        assert!(f.root.join("one.jsonl").exists());
        {let _busy=File::open(f.root.join("one.jsonl")).unwrap();assert!(log_at_checked(&f.root,"one.jsonl",f.root(),true,test_scope).is_err());}
        fs::hard_link(f.root.join("one.jsonl"),f.root.join("hardlink.jsonl")).unwrap();assert!(log_at_checked(&f.root,"one.jsonl",f.root(),true,test_scope).is_err());fs::remove_file(f.root.join("hardlink.jsonl")).unwrap();
        let log=log_at_checked(&f.root,"one.jsonl",f.root(),true,test_scope).unwrap();expected(&json!({"expectedRevision":log.revision}),&log.revision).unwrap();delete_log(log).unwrap();assert!(!f.root.join("one.jsonl").exists());assert!(f.root.join("neighbor.jsonl").exists());
    }
    #[test]fn automation_history_log_ownership_and_batch_are_closed(){
        let f=Fixture::new();write_log(&f,"outside.jsonl",f.root.parent().unwrap().to_str().unwrap());assert!(log_at_checked(&f.root,"outside.jsonl",f.root(),false,test_scope).is_err());
        for name in ["../secret.jsonl","C:\\secret.jsonl",".private.jsonl","ads.jsonl:secret","a/secret.jsonl"]{assert!(log_name(&json!({"id":name})).is_err());}
        assert!(log_targets(&json!({"targets":[{"id":"one.jsonl"},{"id":"one.jsonl"}]})).is_err());assert!(log_targets(&json!({"targets":[]})).is_err());assert!(log_targets(&json!({"targets":(0..21).map(|n|json!({"id":format!("{n}.jsonl")})).collect::<Vec<_>>()})).is_err());
        fs::write(f.root.join("two.jsonl"),format!("{}\n{}\n",json!({"__meta__":true,"cwd":f.root()}),json!({"__meta__":true,"cwd":f.root()}))).unwrap();assert!(log_at_checked(&f.root,"two.jsonl",f.root(),false,test_scope).is_err());
    }
}
