use super::*;
const SNAPSHOT_BYTES:u64=64*1024*1024;
fn hex(bytes:&[u8])->String{bytes.iter().map(|b|format!("{b:02x}")).collect()}

fn snapshot_with(homes:&Homes,provider:&str,id:&str)->Result<Value>{
    if !matches!(provider,"claude"|"codex"|"opencode")||!valid_id(provider,id){return Err("Choose an exact supported provider conversation.".into());}
    if provider=="opencode"{return sql_snapshot(homes,id);}
    let root=canonical_root(&homes.root(provider))?;let found=discover(&root,provider);
    if found.truncated{return Err("Provider history scan is incomplete; narrow/manage it in the provider first.".into());}
    let matches:Vec<_>=found.files.iter().filter(|v|v.id==id).collect();
    if matches.len()!=1{return Err("Provider conversation is missing or ambiguous.".into());}
    let candidate=matches[0];let meta=header(&root,candidate,provider)?;
    resume::verify_explicit_with(homes,provider,id,&meta.cwd)?;
    let mut file=open_confined(&root,&candidate.path)?;
    let before=file.metadata().map_err(|_|"Provider transcript unavailable")?;
    if before.len()>SNAPSHOT_BYTES{return Err("Provider transcript exceeds the 64 MiB reviewed-resume limit.".into());}
    let mut hash=Sha256::new();let mut bytes=0;let mut block=[0u8;65536];
    loop{let n=file.read(&mut block).map_err(|_|"Provider transcript could not be reviewed")?;if n==0{break;}bytes+=n as u64;if bytes>SNAPSHOT_BYTES{return Err("Provider transcript grew beyond the review limit.".into());}hash.update(&block[..n]);}
    let after=file.metadata().map_err(|_|"Provider transcript changed")?;
    if bytes!=before.len()||after.len()!=before.len()||after.modified().ok()!=before.modified().ok(){return Err("Provider transcript changed during review; retry the plan.".into());}
    Ok(json!({"provider":provider,"nativeSessionId":id,"cwd":meta.cwd,"title":meta.title,"contentRevision":hex(&hash.finalize()),"contentBytes":bytes}))
}
fn sql_snapshot(homes:&Homes,id:&str)->Result<Value>{
    let (mut conn,_file)=sql_open(homes)?;let tx=conn.transaction().map_err(|_|"OpenCode history is busy")?;
    sql_snapshot_from(&tx,id)
}
fn sql_snapshot_from(tx:&rusqlite::Connection,id:&str)->Result<Value>{
    use rusqlite::types::ValueRef;
    let sessions=sql_sessions(tx).map_err(|_|"OpenCode conversation unavailable")?;
    let (cwd,title):(String,String)=tx.query_row(&format!("SELECT substr(directory,1,32769),substr(COALESCE(title,''),1,481) FROM {sessions} WHERE id=?1 AND parent_id IS NULL"),[id],|r|Ok((r.get(0)?,r.get(1)?))).map_err(|_|"OpenCode conversation unavailable")?;
    if cwd.is_empty()||cwd.len()>32768||cwd.chars().any(char::is_control){return Err("OpenCode working folder is invalid.".into());}
    let newer=sql_new_layout(&tx,id)?;
    let mut hash=Sha256::new();let mut total=0u64;let mut total_rows=0i64;
    // OpenCode 2 keeps its sessions in `session_v2` and an answer's parts in `session_part`. Both are counted only
    // where they exist, so the revision of a conversation in the older layout is what it was before they were.
    for (table,filter,order,since_two) in [("session","id","id",false),("session_v2","id","id",true),("message","session_id","id",false),("part","session_id","id",false),("session_message","session_id","id",false),("session_part","session_id","message_id,ordinal",true),("session_input","session_id","id",false),("session_context_epoch","session_id","session_id",false),("todo","session_id","position",false)]{
        if since_two&&!sql_table(&tx,table)?{continue}
        hash.update(table.as_bytes());
        if !sql_table(&tx,table)?{hash.update(b"absent");continue}
        let mut info=tx.prepare("SELECT substr(name,1,129) FROM pragma_table_info(?1) LIMIT 65").map_err(|_|"Unsupported history schema")?;
        let columns=info.query_map([table],|r|r.get::<_,String>(0)).map_err(|_|"Unsupported history schema")?.collect::<std::result::Result<Vec<_>,_>>().map_err(|_|"Unsupported history schema")?;
        if columns.is_empty()||columns.len()>64||columns.iter().any(|c|c.is_empty()||c.len()>128||!c.bytes().all(|b|b.is_ascii_alphanumeric()||b==b'_')){return Err("Unsupported OpenCode snapshot columns.".into());}
        let sum=columns.iter().map(|c|format!("coalesce(length(CAST(\"{c}\" AS BLOB)),0)")).collect::<Vec<_>>().join("+");
        let (count,size):(i64,i64)=tx.query_row(&format!("SELECT count(*),coalesce(sum(n),0) FROM (SELECT {sum} AS n FROM {table} WHERE {filter}=?1 LIMIT 10001)"),[id],|r|Ok((r.get(0)?,r.get(1)?))).map_err(|_|"Unsupported OpenCode snapshot schema")?;
        if count<0||total_rows+count>10000||size<0||total+size as u64>SNAPSHOT_BYTES{return Err("OpenCode conversation exceeds the 64 MiB/10000-row snapshot limit.".into());}total+=size as u64;total_rows+=count;
        hash.update(serde_json::to_vec(&columns).unwrap());
        let selected=columns.iter().map(|c|format!("\"{c}\"")).collect::<Vec<_>>().join(",");
        let mut stmt=tx.prepare(&format!("SELECT {selected} FROM {table} WHERE {filter}=?1 ORDER BY {order}")).map_err(|_|"Unsupported OpenCode snapshot schema")?;
        let mut rows=stmt.query([id]).map_err(|_|"OpenCode snapshot unavailable")?;
        while let Some(row)=rows.next().map_err(|_|"OpenCode snapshot unavailable")?{
            hash.update(b"row");for i in 0..columns.len(){let value=row.get_ref(i).map_err(|_|"Invalid OpenCode snapshot cell")?;match value{
                ValueRef::Null=>hash.update(b"null"),ValueRef::Integer(n)=>{hash.update(b"integer");hash.update(n.to_be_bytes());},ValueRef::Real(n)=>{hash.update(b"real");hash.update(n.to_bits().to_be_bytes());},
                ValueRef::Text(bytes)|ValueRef::Blob(bytes)=>{hash.update(if matches!(value,ValueRef::Text(_)){b"text".as_slice()}else{b"blob".as_slice()});hash.update((bytes.len() as u64).to_be_bytes());hash.update(bytes);}
            }}
        }
    }
    let pending=if sql_table(&tx,"session_input")?{tx.query_row("SELECT count(*) FROM session_input WHERE session_id=?1 AND promoted_seq IS NULL",[id],|r|r.get::<_,i64>(0)).map_err(|_|"Unsupported OpenCode queued-input schema")?}else{0};
    if !(0..=10000).contains(&pending){return Err("OpenCode queued-input count exceeds the review limit.".into())}
    Ok(json!({"provider":"opencode","nativeSessionId":id,"cwd":cwd,"title":clean(&title,480,false),"contentRevision":hex(&hash.finalize()),"contentBytes":total,"storageFormat":if newer{"session_message"}else{"message/part"},"pendingInputCount":pending}))
}
pub fn snapshot(provider:&str,id:&str)->Result<Value>{snapshot_with(&Homes::real()?,provider,id)}
pub fn selected_page(input:&Value)->Result<Value>{selected_page_with(&Homes::real()?,input)}
fn selected_page_with(homes:&Homes,input:&Value)->Result<Value>{
    let provider=provider(input)?;let id=input["id"].as_str().filter(|id|valid_id(provider,id)).ok_or("Invalid selected provider history id")?;
    let expected=input["expectedRevision"].as_str().filter(|s|s.len()==64&&s.bytes().all(|c|c.is_ascii_hexdigit())).ok_or("An exact selected-source content revision is required")?;
    let (snapshot,mut page)=if provider=="opencode"{
        let(mut conn,_guard)=sql_open(homes)?;let tx=conn.transaction().map_err(|_|"Selected OpenCode history is busy")?;
        let snapshot=sql_snapshot_from(&tx,id)?;if snapshot["contentRevision"]!=expected{return Err("Selected provider history changed; request a fresh source plan".into());}
        let page=sql_read_from(&tx,input,id)?;(snapshot,page)
    }else{
        let root=canonical_root(&homes.root(provider))?;let found=discover(&root,provider);if found.truncated{return Err("Provider history scan is incomplete".into());}
        let selected:Vec<_>=found.files.iter().filter(|row|row.id==id).collect();if selected.len()!=1{return Err("Selected provider history is missing or ambiguous".into());}
        let path=confined(&root,&selected[0].path)?;
        let _parents=crate::automation_browser::lock_directory(path.parent().ok_or("Provider history parent unavailable")?)?;
        let mut options=std::fs::OpenOptions::new();options.read(true);
        #[cfg(windows)]{use std::os::windows::fs::OpenOptionsExt;options.share_mode(1).custom_flags(0x00200000);}
        let guard=options.open(&path).map_err(|_|"Selected provider history is actively changing or unavailable; retry after it is idle")?;
        if opened_path(&guard,&path)?!=path{return Err("Provider history identity changed".into());}
        let snapshot=snapshot_with(homes,provider,id)?;if snapshot["contentRevision"]!=expected{return Err("Selected provider history changed; request a fresh source plan".into());}
        let page=read_with(homes,input)?;(snapshot,page)
    };
    if page["cwd"]!=snapshot["cwd"]{return Err("Provider history folder differs from the selected source".into());}
    page["source"]=snapshot;page["scope"]=json!("one explicitly reviewed OS-profile provider transcript page; may be outside the project");page["launched"]=json!(false);page["grantsChanged"]=json!(false);Ok(page)
}
pub fn verify(provider:&str,id:&str,cwd:&str,expected:&str)->Result<()>{
    verify_with(&Homes::real()?,provider,id,cwd,expected)
}
fn verify_with(homes:&Homes,provider:&str,id:&str,cwd:&str,expected:&str)->Result<()>{
    if expected.len()!=64||!expected.bytes().all(|b|b.is_ascii_hexdigit()){return Err("An exact provider content revision is required.".into());}
    let now=snapshot_with(homes,provider,id)?;
    if norm_cwd(now["cwd"].as_str().unwrap_or(""))!=norm_cwd(cwd)||now["contentRevision"]!=expected{return Err("Reviewed provider conversation changed before process start. Read a fresh resume plan.".into());}Ok(())
}

#[cfg(test)]mod tests{
    use super::*;
    const ID:&str="11111111-2222-3333-4444-555555555555";
    struct Fixture{root:PathBuf,homes:Homes}
    impl Fixture{fn new()->Self{
        let root=std::env::temp_dir().join(format!("spale-automation-resume-{}",crate::core::new_uuid()));
        let homes=Homes{claude:root.join("claude/projects"),codex:root.join("codex"),opencode:root.join("opencode")};
        for p in [&homes.claude,&homes.codex.join("sessions"),&homes.opencode]{std::fs::create_dir_all(p).unwrap();}Self{root,homes}
    }
    fn codex(&self)->PathBuf{let p=self.homes.codex.join("sessions").join(format!("rollout-2026-09-11T01-08-59-{ID}.jsonl"));std::fs::write(&p,format!("{}\n{}\n",json!({"type":"session_meta","payload":{"id":ID,"cwd":"D:/fixture","timestamp":"2026-09-10T17:08:59.779Z"}}),json!({"type":"response_item","payload":{"type":"message","role":"assistant","content":[{"type":"output_text","text":"private body"}]}}))).unwrap();p}
    fn sql(&self)->rusqlite::Connection{let db=rusqlite::Connection::open(self.homes.opencode.join("opencode.db")).unwrap();db.execute_batch("CREATE TABLE session(id TEXT PRIMARY KEY,directory TEXT,parent_id TEXT,title TEXT,time_created INTEGER);CREATE TABLE message(id TEXT PRIMARY KEY,session_id TEXT,data TEXT);CREATE TABLE part(id TEXT PRIMARY KEY,session_id TEXT,data BLOB);INSERT INTO session VALUES('ses_exact','D:/fixture',NULL,'Title',1);INSERT INTO message VALUES('m1','ses_exact','private body');INSERT INTO part VALUES('p1','ses_exact',X'000102');").unwrap();db}
    }
    impl Drop for Fixture{fn drop(&mut self){let _=std::fs::remove_dir_all(&self.root);}}
    #[test]fn automation_resume_jsonl_binds_full_content_without_disclosure(){
        let f=Fixture::new();let p=f.codex();let a=snapshot_with(&f.homes,"codex",ID).unwrap();
        assert!(!a.to_string().contains("private body"));assert_eq!(a["cwd"],"D:/fixture");
        use std::io::Write;std::fs::OpenOptions::new().append(true).open(p).unwrap().write_all(b"another complete provider event\n").unwrap();
        let b=snapshot_with(&f.homes,"codex",ID).unwrap();assert_ne!(a["contentRevision"],b["contentRevision"]);
    }
    #[test]fn automation_resume_rejects_oversize_ambiguous_and_injected_identity(){
        let f=Fixture::new();let p=f.codex();assert!(snapshot_with(&f.homes,"codex","../other").is_err());
        let other=f.homes.codex.join("sessions/duplicate");std::fs::create_dir(&other).unwrap();std::fs::copy(&p,other.join(p.file_name().unwrap())).unwrap();assert!(snapshot_with(&f.homes,"codex",ID).is_err());std::fs::remove_dir_all(other).unwrap();
        std::fs::OpenOptions::new().write(true).open(p).unwrap().set_len(SNAPSHOT_BYTES+1).unwrap();assert!(snapshot_with(&f.homes,"codex",ID).unwrap_err().contains("64 MiB"));
    }
    #[test]fn automation_resume_sql_binds_exact_conversation_all_cells_read_only(){
        let f=Fixture::new();let db=f.sql();let a=snapshot_with(&f.homes,"opencode","ses_exact").unwrap();assert!(!a.to_string().contains("private body"));
        db.execute("INSERT INTO message VALUES('unrelated','ses_other','different')",[]).unwrap();assert_eq!(a["contentRevision"],snapshot_with(&f.homes,"opencode","ses_exact").unwrap()["contentRevision"]);
        db.execute("UPDATE part SET data=X'000103' WHERE id='p1'",[]).unwrap();assert_ne!(a["contentRevision"],snapshot_with(&f.homes,"opencode","ses_exact").unwrap()["contentRevision"]);
        let before=std::fs::read(f.homes.opencode.join("opencode.db")).unwrap();snapshot_with(&f.homes,"opencode","ses_exact").unwrap();assert_eq!(before,std::fs::read(f.homes.opencode.join("opencode.db")).unwrap());
    }
    #[test]fn automation_resume_sql_refuses_malformed_layout_and_oversize_before_loading_blobs(){
        let f=Fixture::new();let db=f.sql();db.execute_batch("CREATE TABLE session_message(session_id TEXT);INSERT INTO session_message VALUES('ses_exact');").unwrap();assert!(snapshot_with(&f.homes,"opencode","ses_exact").unwrap_err().contains("session_message columns"));
        db.execute("DROP TABLE session_message",[]).unwrap();db.execute("UPDATE part SET data=zeroblob(?1)",[(SNAPSHOT_BYTES+1) as i64]).unwrap();assert!(snapshot_with(&f.homes,"opencode","ses_exact").unwrap_err().contains("64 MiB"));
    }
    fn new_sql(f:&Fixture)->rusqlite::Connection{
        let db=f.sql();db.execute_batch(OPENCODE_NEW_FIXTURE_SQL).unwrap();db.execute_batch("INSERT INTO session_message VALUES('msg_new','ses_exact','assistant',1,1,2,'{\"content\":[{\"type\":\"text\",\"text\":\"private new body\"}]}');INSERT INTO session_input VALUES('input_one','ses_exact','{\"text\":\"private queued input\"}','queue',2,NULL,1);INSERT INTO session_context_epoch VALUES('ses_exact','baseline','{\"private\":\"context\"}',1);INSERT INTO todo VALUES('ses_exact',0,'private task','pending');").unwrap();db
    }
    #[test]fn automation_resume_opencode_2_binds_the_parts_of_an_answer_and_leaves_older_revisions_as_they_were(){
        let f=Fixture::new();let db=new_sql(&f);let older=snapshot_with(&f.homes,"opencode","ses_exact").unwrap();
        db.execute_batch("CREATE TABLE unrelated(id TEXT);").unwrap();
        assert_eq!(older["contentRevision"],snapshot_with(&f.homes,"opencode","ses_exact").unwrap()["contentRevision"],"a database without OpenCode 2's tables keeps the revision it had");
        db.execute_batch("CREATE TABLE session_part(message_id TEXT NOT NULL,session_id TEXT NOT NULL,ordinal INTEGER NOT NULL,type TEXT NOT NULL,call_id TEXT,time_created INTEGER,time_updated INTEGER,data TEXT NOT NULL);INSERT INTO session_part VALUES('msg_new','ses_exact',0,'text',NULL,1,2,'{\"type\":\"text\",\"text\":\"private part\"}');INSERT INTO session_part VALUES('msg_new','ses_other',0,'text',NULL,1,2,'{\"type\":\"text\",\"text\":\"another conversation\"}');").unwrap();
        let parted=snapshot_with(&f.homes,"opencode","ses_exact").unwrap();
        assert_ne!(older["contentRevision"],parted["contentRevision"],"the parts of an answer are part of what was reviewed");
        assert!(parted["contentBytes"].as_u64().unwrap()>older["contentBytes"].as_u64().unwrap());assert!(!parted.to_string().contains("private"));
        db.execute("UPDATE session_part SET data='{}' WHERE session_id='ses_other'",[]).unwrap();
        assert_eq!(parted["contentRevision"],snapshot_with(&f.homes,"opencode","ses_exact").unwrap()["contentRevision"],"another conversation's parts are not this one's");
        db.execute("UPDATE session_part SET data='{\"type\":\"text\",\"text\":\"changed\"}' WHERE session_id='ses_exact'",[]).unwrap();
        assert_ne!(parted["contentRevision"],snapshot_with(&f.homes,"opencode","ses_exact").unwrap()["contentRevision"],"a changed part is a changed conversation");
        // An answer as OpenCode 2 writes it: nothing in the message itself, its text in the parts.
        db.execute_batch("INSERT INTO session_message VALUES('msg_two','ses_exact','assistant',2,1,2,'{\"content\":[]}');INSERT INTO session_part VALUES('msg_two','ses_exact',0,'text',NULL,1,2,'{\"type\":\"text\",\"text\":\"the answer kept in a part\"}');").unwrap();
        let now=snapshot_with(&f.homes,"opencode","ses_exact").unwrap();
        let page=selected_page_with(&f.homes,&json!({"provider":"opencode","id":"ses_exact","expectedRevision":now["contentRevision"]})).unwrap();
        assert!(page.to_string().contains("the answer kept in a part"),"the page handed on carries the text of the answer");
        assert!(selected_page_with(&f.homes,&json!({"provider":"opencode","id":"ses_exact","expectedRevision":parted["contentRevision"]})).unwrap_err().contains("changed"),"a revision reviewed before the answer no longer stands");
    }
    #[test]fn automation_resume_opencode_new_layout_binds_every_retained_projection_and_scope(){
        let f=Fixture::new();let db=new_sql(&f);let mut before=snapshot_with(&f.homes,"opencode","ses_exact").unwrap();assert_eq!(before["storageFormat"],"session_message");assert_eq!(before["pendingInputCount"],1);assert!(!before.to_string().contains("private"));
        db.execute("INSERT INTO session_message VALUES('msg_foreign','ses_other','user',1,1,2,'{}')",[]).unwrap();assert_eq!(before["contentRevision"],snapshot_with(&f.homes,"opencode","ses_exact").unwrap()["contentRevision"]);
        for update in ["UPDATE session_message SET data='{}' WHERE id='msg_new'","UPDATE session_input SET promoted_seq=3 WHERE id='input_one'","UPDATE session_context_epoch SET baseline='changed' WHERE session_id='ses_exact'","UPDATE todo SET status='complete' WHERE session_id='ses_exact'","UPDATE message SET data='changed legacy' WHERE id='m1'"]{
            assert!(verify_with(&f.homes,"opencode","ses_exact","D:/fixture",before["contentRevision"].as_str().unwrap()).is_ok());db.execute(update,[]).unwrap();assert!(verify_with(&f.homes,"opencode","ses_exact","D:/fixture",before["contentRevision"].as_str().unwrap()).unwrap_err().contains("changed"));before=snapshot_with(&f.homes,"opencode","ses_exact").unwrap();
        }
        assert_eq!(before["pendingInputCount"],0);assert!(verify_with(&f.homes,"opencode","ses_exact","D:/other",before["contentRevision"].as_str().unwrap()).is_err());
    }
    #[test]fn automation_resume_opencode_new_snapshot_uses_one_wal_read_transaction(){
        let f=Fixture::new();let db=new_sql(&f);db.execute_batch("PRAGMA journal_mode=WAL").unwrap();let before=snapshot_with(&f.homes,"opencode","ses_exact").unwrap();
        let (reader,_guard)=sql_open(&f.homes).unwrap();reader.execute_batch("BEGIN").unwrap();let _:String=reader.query_row("SELECT title FROM session WHERE id='ses_exact'",[],|r|r.get(0)).unwrap();
        db.execute("UPDATE session_message SET data='changed concurrently' WHERE id='msg_new'",[]).unwrap();assert_eq!(before["contentRevision"],sql_snapshot_from(&reader,"ses_exact").unwrap()["contentRevision"]);assert_ne!(before["contentRevision"],snapshot_with(&f.homes,"opencode","ses_exact").unwrap()["contentRevision"]);
    }
    #[test]fn automation_resume_opencode_new_projection_bounds_and_view_spoofs_fail_closed(){
        let f=Fixture::new();let db=new_sql(&f);db.execute("UPDATE session_input SET prompt=zeroblob(?1)",[(SNAPSHOT_BYTES+1) as i64]).unwrap();assert!(snapshot_with(&f.homes,"opencode","ses_exact").unwrap_err().contains("64 MiB"));
        db.execute_batch("UPDATE session_input SET prompt='{}';DROP TABLE session_context_epoch;CREATE VIEW session_context_epoch AS SELECT 'ses_exact' AS session_id,'forged' AS snapshot").unwrap();assert!(snapshot_with(&f.homes,"opencode","ses_exact").unwrap_err().contains("ordinary storage"));
        db.execute_batch("DROP VIEW session_context_epoch;WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<10001) INSERT INTO session_message SELECT 'many_'||i,'ses_exact','system',i+10,1,2,'{}' FROM n").unwrap();assert!(snapshot_with(&f.homes,"opencode","ses_exact").unwrap_err().contains("10000-row"));
    }
    #[test]fn automation_selected_source_jsonl_reads_only_the_reviewed_revision(){
        use std::io::Write;
        let f=Fixture::new();let path=f.codex();let snapshot=snapshot_with(&f.homes,"codex",ID).unwrap();
        let input=json!({"provider":"codex","id":ID,"expectedRevision":snapshot["contentRevision"]});
        let page=selected_page_with(&f.homes,&input).unwrap();assert_eq!(page["launched"],false);assert_eq!(page["grantsChanged"],false);assert!(page.to_string().contains("private body"));assert_eq!(page["source"]["contentRevision"],input["expectedRevision"]);
        std::fs::OpenOptions::new().append(true).open(&path).unwrap().write_all(b"{\"type\":\"event_msg\"}\n").unwrap();assert!(selected_page_with(&f.homes,&input).unwrap_err().contains("changed"));
        use std::os::windows::fs::OpenOptionsExt;let _writer=std::fs::OpenOptions::new().write(true).share_mode(3).open(&path).unwrap();let snapshot=snapshot_with(&f.homes,"codex",ID).unwrap();assert!(selected_page_with(&f.homes,&json!({"provider":"codex","id":ID,"expectedRevision":snapshot["contentRevision"]})).unwrap_err().contains("actively changing"));
    }
    #[test]fn automation_selected_source_sql_page_and_revision_share_one_read_snapshot(){
        let f=Fixture::new();let db=new_sql(&f);let before=snapshot_with(&f.homes,"opencode","ses_exact").unwrap();
        let input=json!({"provider":"opencode","id":"ses_exact","expectedRevision":before["contentRevision"]});let page=selected_page_with(&f.homes,&input).unwrap();assert!(page.to_string().contains("private new body"));assert!(!page.to_string().contains("private queued input"));assert_eq!(page["source"]["pendingInputCount"],1);
        db.execute("UPDATE session_message SET data='{}' WHERE id='msg_new'",[]).unwrap();assert!(selected_page_with(&f.homes,&input).unwrap_err().contains("changed"));
    }
}
