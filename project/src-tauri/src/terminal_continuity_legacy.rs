use super::*;
use sha2::{Digest,Sha256};
const MAX_WORKSPACES: usize = 1024;
struct Anchor { archive:String, provider:String, cwd:String, created:i64 }
fn key_parts(key:&str) -> Option<(&str,usize)> {
    let rest=key.strip_prefix("workspace-")?;
    let (hash,slot)=rest.rsplit_once('-')?;
    if hash.len()!=64 || !hash.bytes().all(|b| b.is_ascii_hexdigit()) { return None; }
    let index:usize=slot.parse().ok()?;
    if index>255 || index.to_string()!=slot { return None; }
    Some((hash,index))
}
fn anchor(dir:&Path,hash:&str,slot:usize,uid:i64) -> Result<Option<Anchor>,String> {
    let workspace_path=dir.join("spalestudio.db");
    if !workspace_path.is_file() { return Ok(None); }
    let workspaces=Connection::open_with_flags(&workspace_path,OpenFlags::SQLITE_OPEN_READ_ONLY).map_err(|e|e.to_string())?;
    workspaces.busy_timeout(std::time::Duration::from_millis(400)).map_err(|e|e.to_string())?;
    workspaces.execute_batch("PRAGMA cache_size=-1024; PRAGMA mmap_size=0;").map_err(|e|e.to_string())?;
    let mut ids=workspaces.prepare(&format!("SELECT id FROM workspaces WHERE {} LIMIT 1025",crate::data::UID_SCOPE)).map_err(|e|e.to_string())?;
    let rows=ids.query_map([uid],|r|r.get::<_,String>(0)).map_err(|e|e.to_string())?;
    let mut selected=None;
    for (index,id) in rows.enumerate() {
        if index>=MAX_WORKSPACES { return Ok(None); }
        let id=id.map_err(|e|e.to_string())?;
        if id.len()>1024 { continue; }
        if Sha256::digest(id.as_bytes()).iter().map(|b|format!("{b:02x}")).collect::<String>()==hash { selected=Some(id); }
    }
    let Some(id)=selected else { return Ok(None) };
    let row:Option<(String,String,String)>=workspaces.query_row(&format!("SELECT state_json,created_at,updated_at FROM workspaces WHERE {} AND id=?2 AND length(state_json)<=2097152",crate::data::UID_SCOPE),params![uid,id],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?))).optional().map_err(|e|e.to_string())?;
    let Some((raw,created,updated))=row else { return Ok(None) };
    if created!=updated { return Ok(None); }
    let at=crate::agentusage::iso_ms(&created);
    if at<=0 { return Ok(None); }
    let data:Value=serde_json::from_str(&raw).map_err(|e|e.to_string())?;
    let config=&data["terminalConfigs"][slot];
    if config.is_null() || config["archiveId"].as_str().is_some_and(|v|!v.is_empty()) || config["historyKey"].as_str().is_some_and(|v|!v.is_empty()) { return Ok(None); }
    let Some(session)=data["terminalSessionIds"][slot].as_str().filter(|v|!v.is_empty()&&v.len()<=128) else { return Ok(None) };
    let provider=if config["type"]=="agent" { config["cliId"].as_str().unwrap_or("claude") } else { "terminal" };
    let Some(cwd)=config["cwd"].as_str().filter(|v|!v.is_empty()&&v.len()<=32768) else { return Ok(None) };
    let path=dir.join("agent-session-history.sqlite");
    if !path.is_file() { return Ok(None); }
    let history=Connection::open_with_flags(path,OpenFlags::SQLITE_OPEN_READ_ONLY).map_err(|e|e.to_string())?;
    history.busy_timeout(std::time::Duration::from_millis(400)).map_err(|e|e.to_string())?;
    let mut stmt=history.prepare("SELECT id,created_at,cwd FROM sessions WHERE session_id=?1 AND provider=?2 AND created_at>=?3 AND created_at<=?4 AND lower(rtrim(replace(cwd,char(92),'/'),'/'))=?5 LIMIT 2").map_err(|e|e.to_string())?;
    let rows=stmt.query_map(params![session,provider,at,at+30000,crate::agentusage::norm_dir(cwd)],|r|Ok((r.get::<_,String>(0)?,r.get::<_,i64>(1)?,r.get::<_,String>(2)?))).map_err(|e|e.to_string())?;
    let rows:Vec<_>=rows.collect::<rusqlite::Result<_>>().map_err(|e|e.to_string())?;
    if rows.len()!=1 { return Ok(None); }
    let (archive,created,cwd)=rows.into_iter().next().unwrap();
    Ok(Some(Anchor {archive,provider:provider.into(),cwd,created}))
}
fn attach(dir:&Path,key:&str,fallback:Option<&str>,anchor:&Anchor) -> Result<(),String> {
    archive_exists(dir,&anchor.archive)?;
    let mut db=open(dir)?;
    let tx=db.transaction_with_behavior(TransactionBehavior::Immediate).map_err(|e|e.to_string())?;
    let current=lineage(&tx,dir,head(&tx,key)?.or_else(||fallback.map(str::to_owned)))?;
    if !current.contains(&anchor.archive) {
        let ancestors=lineage(&tx,dir,Some(anchor.archive.clone()))?;
        if current.len()+ancestors.len()>MAX_GENERATIONS || ancestors.iter().any(|id|current.contains(id)) { return Ok(()); }
        let history=Connection::open_with_flags(dir.join("agent-session-history.sqlite"),OpenFlags::SQLITE_OPEN_READ_ONLY).map_err(|e|e.to_string())?;
        for id in &current {
            let record:Option<(String,String,i64,Option<String>,i64)>=history.query_row("SELECT provider,cwd,created_at,native_id,task_titled FROM sessions WHERE id=?1",[id],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?))).optional().map_err(|e|e.to_string())?;
            let Some((provider,cwd,created,native,prompted))=record else { return Ok(()) };
            if provider!=anchor.provider || crate::agentusage::norm_dir(&cwd)!=crate::agentusage::norm_dir(&anchor.cwd) || created<=anchor.created || prompted!=0 || native.is_some_and(|v|!v.is_empty()) { return Ok(()); }
        }
        if let Some(first)=current.first() {
            tx.execute("INSERT INTO links(archive_id,parent_archive_id) VALUES(?1,?2) ON CONFLICT(archive_id) DO UPDATE SET parent_archive_id=excluded.parent_archive_id WHERE links.parent_archive_id IS NULL",params![first,anchor.archive]).map_err(|e|e.to_string())?;
        }
    }
    let latest=current.last().unwrap_or(&anchor.archive);
    tx.execute("INSERT INTO heads(history_key,archive_id) VALUES(?1,?2) ON CONFLICT(history_key) DO NOTHING",params![key,latest]).map_err(|e|e.to_string())?;
    tx.execute("INSERT INTO legacy_anchors(history_key,archive_id) VALUES(?1,?2) ON CONFLICT(history_key) DO NOTHING",params![key,anchor.archive]).map_err(|e|e.to_string())?;
    tx.commit().map_err(|e|e.to_string())
}
pub(super) fn recover(dir:&Path,key:&str,fallback:Option<&str>,uid:i64) -> Result<(),String> {
    let Some((hash,slot))=key_parts(key) else { return Ok(()) };
    let db=open(dir)?;
    let exists:bool=db.query_row("SELECT EXISTS(SELECT 1 FROM legacy_anchors WHERE history_key=?1)",[key],|r|r.get(0)).map_err(|e|e.to_string())?;
    if exists { return Ok(()); }
    drop(db);
    if let Some(anchor)=anchor(dir,hash,slot,uid)? { attach(dir,key,fallback,&anchor)?; }
    Ok(())
}


#[cfg(test)]
mod tests {
    use super::*;
    struct Fixture {dir:PathBuf,key:String}
    impl Fixture {
        fn new() -> Self {
            let dir=std::env::temp_dir().join(format!("spale-legacy-anchor-{}",crate::core::new_uuid()));
            std::fs::create_dir_all(dir.join("terminal-history")).unwrap();
            let key=format!("workspace-{}-0",Sha256::digest(b"saved-workspace").iter().map(|b|format!("{b:02x}")).collect::<String>());
            let db=Connection::open(dir.join("spalestudio.db")).unwrap();
            db.execute_batch("CREATE TABLE workspaces(id TEXT,user_id INTEGER,state_json TEXT,created_at TEXT,updated_at TEXT);").unwrap();
            let config=json!({"terminalSessionIds":["t1"],"terminalConfigs":[{"type":"agent","cliId":"codex","cwd":"D:/fixture"}]});
            db.execute("INSERT INTO workspaces VALUES('saved-workspace',7,?1,'2026-09-10T17:08:58.734Z','2026-09-10T17:08:58.734Z')",[config.to_string()]).unwrap();
            let history=Connection::open(dir.join("agent-session-history.sqlite")).unwrap();
            history.execute_batch("CREATE TABLE sessions(id TEXT,session_id TEXT,provider TEXT,cwd TEXT,created_at INTEGER,native_id TEXT,task_titled INTEGER);").unwrap();
            Self {dir,key}
        }
        fn archive(&self,id:&str,created:i64,native:Option<&str>,prompted:i64) {
            std::fs::write(self.dir.join("terminal-history").join(format!("{id}.jsonl")),b"{\"kind\":\"start\",\"seq\":1}\n").unwrap();
            let db=Connection::open(self.dir.join("agent-session-history.sqlite")).unwrap();
            db.execute("INSERT INTO sessions VALUES(?1,'t1','codex','D:/fixture',?2,?3,?4)",params![id,created,native,prompted]).unwrap();
        }
        fn original(&self) { self.archive("original",1789060138938,None,1); }
        fn current(&self,native:Option<&str>,prompted:i64) {
            self.archive("failed1",1789063000000,None,0);
            self.archive("failed2",1789063100000,native,prompted);
            record_start_at(&self.dir,&self.key,None,"failed1").unwrap();
            record_start_at(&self.dir,&self.key,Some("failed1"),"failed2").unwrap();
        }
        fn chain(&self)->Vec<String> {let db=open(&self.dir).unwrap();lineage(&db,&self.dir,head(&db,&self.key).unwrap()).unwrap()}
        fn run(&self) {recover(&self.dir,&self.key,None,7).unwrap();}
    }
    #[test]
    fn exact_saved_initial_slot_recovers_original_and_keeps_failed_head_and_outputs() {
        let f=Fixture::new();f.original();f.current(None,0);f.run();
        assert_eq!(f.chain(),["original","failed1","failed2"]);f.run();assert_eq!(f.chain(),["original","failed1","failed2"]);
        let db=Connection::open(f.dir.join("spalestudio.db")).unwrap();
        let raw:String=db.query_row("SELECT state_json FROM workspaces",[],|r|r.get(0)).unwrap();
        assert!(!raw.contains("archiveId"));assert!(!raw.contains("historyKey"));
    }
    #[test]
    fn an_unopened_legacy_slot_attaches_original_without_new_process() {
        let f=Fixture::new();f.original();f.run();assert_eq!(f.chain(),["original"]);
    }
    #[test]
    fn known_new_native_id_or_prompted_work_is_never_replaced() {
        for (native,prompted) in [(Some("known-session"),0),(None,1)] {
            let f=Fixture::new();f.original();f.current(native,prompted);f.run();assert_eq!(f.chain(),["failed1","failed2"]);
        }
    }
    #[test]
    fn newer_fallback_archive_is_checked_even_before_key_has_a_head() {
        let f=Fixture::new();f.original();f.archive("actual-new",1789063000000,Some("known-session"),1);
        recover(&f.dir,&f.key,Some("actual-new"),7).unwrap();assert!(f.chain().is_empty());
        let db=open(&f.dir).unwrap();assert_eq!(lineage(&db,&f.dir,Some("actual-new".into())).unwrap(),["actual-new"]);
    }
    #[test]
    fn reused_runtime_ids_in_creation_window_are_ambiguous() {
        let f=Fixture::new();f.original();f.archive("competing",1789060139950,None,0);f.current(None,0);f.run();assert_eq!(f.chain(),["failed1","failed2"]);
    }
    #[test]
    fn other_accounts_and_changed_legacy_saves_are_not_guessed() {
        let f=Fixture::new();f.original();recover(&f.dir,&f.key,None,8).unwrap();assert!(f.chain().is_empty());
        let db=Connection::open(f.dir.join("spalestudio.db")).unwrap();db.execute("UPDATE workspaces SET updated_at='2026-09-10T18:08:58.734Z'",[]).unwrap();
        f.run();assert!(f.chain().is_empty());
    }
    #[test]
    fn wrong_provider_folder_or_recorded_archive_blocks_initial_layout_inference() {
        for change in ["UPDATE sessions SET provider='claude'","UPDATE sessions SET cwd='D:/other'"] {
            let f=Fixture::new();f.original();let db=Connection::open(f.dir.join("agent-session-history.sqlite")).unwrap();db.execute(change,[]).unwrap();f.run();assert!(f.chain().is_empty());
        }
        let f=Fixture::new();f.original();let db=Connection::open(f.dir.join("spalestudio.db")).unwrap();
        db.execute("UPDATE workspaces SET state_json=?1",[json!({"terminalSessionIds":["t1"],"terminalConfigs":[{"archiveId":"existing","type":"agent","cliId":"codex","cwd":"D:/fixture"}]}).to_string()]).unwrap();
        f.run();assert!(f.chain().is_empty());
    }
}
