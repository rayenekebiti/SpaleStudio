use rusqlite::{Connection, OpenFlags, OptionalExtension, TransactionBehavior};
use serde_json::{json, Value};

const FIELDS:&[&str]=&["id","userId","notebookId","title","content","tags","category","isPinned","isJournal","journalDate","template","projectPath"];
fn row(conn:&Connection,id:i64,uid:i64)->Result<Value,String>{
    let sql=format!("SELECT {} FROM notes WHERE id=?1 AND (?2<0 OR user_id=?2 OR user_id=0) AND length(COALESCE(content,''))<=262144 AND length(COALESCE(title,''))<=4096 AND length(COALESCE(tags,''))<=8192 AND length(COALESCE(category,''))<=256",super::NOTE_COLS);
    let mut stmt=conn.prepare(&sql).map_err(|_|"Stored note schema is unavailable")?;
    let names:Vec<_>=stmt.column_names().iter().map(|v|v.to_string()).collect();
    stmt.query_row(rusqlite::params![id,uid],|row|{
        let mut output=serde_json::Map::new();
        for(i,name)in names.iter().enumerate(){let value=match row.get_ref(i)?{
            rusqlite::types::ValueRef::Null=>Value::Null,
            rusqlite::types::ValueRef::Integer(v)=>json!(v),
            rusqlite::types::ValueRef::Text(v)=>json!(String::from_utf8_lossy(v)),
            _=>return Err(rusqlite::Error::InvalidQuery),
        };output.insert(name.clone(),value);}
        Ok(Value::Object(output))
    }).optional().map_err(|_|"Cannot read exact stored note")?.ok_or("The note is unavailable in this account or exceeds supported bounds".into())
}
pub fn snapshot(id:i64)->Result<Value,String>{
    let uid=crate::data::current_user_id_existing()?.unwrap_or(-1);
    let conn=Connection::open_with_flags(crate::core::db_path(),OpenFlags::SQLITE_OPEN_READ_ONLY|OpenFlags::SQLITE_OPEN_NO_MUTEX).map_err(|_|"Existing notes database is unavailable")?;
    row(&conn,id,uid)
}
fn baseline(value:&Value)->Value {
    let mut result=serde_json::Map::new();
    for field in FIELDS {let mut item=value[*field].clone();if *field=="tags"{if let Some(raw)=item.as_str(){item=serde_json::from_str(raw).unwrap_or_else(|_|json!(raw));}}
        result.insert((*field).into(),item);
    }
    Value::Object(result)
}
fn validate_adoption(captured:&Value,loaded:&Value,state:&Value)->Result<(),String>{
    if loaded.to_string().len()>512*1024||baseline(captured)!=baseline(loaded){return Err("The saved Note changed before docking; its detached window was kept".into());}
    if state["dirty"]!=false||state["saving"]!=false||state["id"]!=captured["id"]{return Err("Docking requires the exact acknowledged clean Note".into());}
    let editable=json!({"title":state["title"],"content":state["content"],"tags":state["tags"],"category":state["category"],"notebookId":state["notebookId"]});
    draft(&editable)?;
    let saved=baseline(captured);
    if ["title","content","tags","category","notebookId"].iter().any(|key|editable[*key]!=saved[*key]){return Err("The detached Note differs from its saved row; save or resolve it before docking".into());}
    Ok(())
}
pub fn verify_adoption(id:i64,loaded:&Value,state:&Value)->Result<(),String>{validate_adoption(&snapshot(id)?,loaded,state)}
fn draft(input:&Value)->Result<(String,String,String,String,Option<i64>),String>{
    let object=input.as_object().ok_or("Note draft must be an object")?;
    if object.len()!=5||object.keys().any(|k|!matches!(k.as_str(),"title"|"content"|"tags"|"category"|"notebookId")){return Err("Note save accepts only the five editable draft fields".into());}
    let string=|key:&str,limit:usize|input[key].as_str().filter(|s|s.len()<=limit).map(str::to_owned).ok_or_else(||format!("Invalid note {key}"));
    let title=string("title",4096)?;let content=string("content",262144)?;let category=string("category",256)?;
    let tags=input["tags"].as_array().filter(|a|a.len()<=100&&a.iter().all(|s|s.as_str().is_some_and(|s|s.len()<=100))).ok_or("Invalid note tags")?.clone();
    let notebook=if input["notebookId"].is_null(){None}else{Some(input["notebookId"].as_i64().filter(|n|*n>0).ok_or("Invalid notebook identity")?)};
    Ok((title,content,Value::Array(tags).to_string(),category,notebook))
}
fn save_at(conn:&mut Connection,captured:&Value,input:&Value,loaded:&Value)->Result<Value,String>{
    if captured.to_string().len()>512*1024||loaded.to_string().len()>512*1024||baseline(captured)!=baseline(loaded){return Err("The editor's loaded note differs from storage; reload or resolve the conflict before saving".into());}
    let id=captured["id"].as_i64().ok_or("Missing captured note id")?;let uid=captured["userId"].as_i64().ok_or("Missing captured note account")?;
    let(title,content,tags,category,notebook)=draft(input)?;
    let tx=conn.transaction_with_behavior(TransactionBehavior::Immediate).map_err(|_|"Notes are busy; the detached draft was kept")?;
    let current=row(&tx,id,uid)?;
    if current!=*captured{return Err("The stored note changed after dispatch; the detached draft was kept".into());}
    if let Some(notebook)=notebook{
        let owner:Option<i64>=tx.query_row("SELECT user_id FROM notebooks WHERE id=?1",[notebook],|row|row.get(0)).optional().map_err(|_|"Notebook lookup failed")?;
        if !owner.is_some_and(|owner|owner==uid||owner==0){return Err("Destination notebook does not belong to the captured note account".into());}
    }
    let changed=tx.execute("UPDATE notes SET title=?1,content=?2,tags=?3,category=?4,notebook_id=?5,word_count=?6,updated_at=datetime('now') WHERE id=?7 AND user_id=?8",rusqlite::params![title,content,tags,category,notebook,super::word_count(&content),id,uid]).map_err(|_|"Note save failed; detached draft was kept")?;
    if changed!=1{return Err("The captured note no longer exists".into());}
    let saved=row(&tx,id,uid)?;tx.commit().map_err(|_|"Note save could not commit; inspect before retrying")?;Ok(saved)
}
pub fn save(captured:&Value,input:&Value,loaded:&Value)->Result<Value,String>{
    let mut conn=Connection::open_with_flags(crate::core::db_path(),OpenFlags::SQLITE_OPEN_READ_WRITE|OpenFlags::SQLITE_OPEN_NO_MUTEX).map_err(|_|"Existing notes database is unavailable")?;
    conn.busy_timeout(std::time::Duration::from_secs(2)).map_err(|_|"Cannot configure bounded note transaction")?;
    save_at(&mut conn,captured,input,loaded)
}
#[cfg(test)]mod tests{
    use super::*;
    fn fixture()->Connection{let c=Connection::open_in_memory().unwrap();c.execute_batch("CREATE TABLE notes(id INTEGER PRIMARY KEY,user_id INTEGER,notebook_id INTEGER,title TEXT,content TEXT,tags TEXT,category TEXT,is_pinned INTEGER,is_journal INTEGER,journal_date TEXT,template TEXT,project_path TEXT,word_count INTEGER,created_at TEXT,updated_at TEXT);CREATE TABLE notebooks(id INTEGER PRIMARY KEY,user_id INTEGER);INSERT INTO notes VALUES(7,11,NULL,'Before','old body','[]','General',0,0,NULL,NULL,NULL,2,'created','updated');INSERT INTO notes VALUES(8,12,NULL,'Other','keep','[]','General',0,0,NULL,NULL,NULL,1,'created','updated');INSERT INTO notebooks VALUES(1,11),(2,12);").unwrap();c}
    fn edit()->Value{json!({"title":"After","content":"new body","tags":["tag"],"category":"General","notebookId":1})}
    #[test]fn automation_floating_note_save_binds_original_uid_and_acknowledges_row(){let mut c=fixture();let before=row(&c,7,11).unwrap();let mut loaded=before.clone();loaded["updatedAt"]=json!("synthetic UI time");let saved=save_at(&mut c,&before,&edit(),&loaded).unwrap();assert_eq!(saved["userId"],11);assert_eq!(saved["content"],"new body");assert_eq!(row(&c,8,12).unwrap()["content"],"keep");}
    #[test]fn automation_floating_note_save_preserves_external_changes_and_stale_drafts(){let mut c=fixture();let before=row(&c,7,11).unwrap();let mut loaded=before.clone();loaded["content"]=json!("older loaded draft");assert!(save_at(&mut c,&before,&edit(),&loaded).is_err());c.execute("UPDATE notes SET content='external' WHERE id=7",[]).unwrap();assert!(save_at(&mut c,&before,&edit(),&before).is_err());assert_eq!(row(&c,7,11).unwrap()["content"],"external");}
    #[test]fn automation_floating_note_save_refuses_foreign_notebook_and_extra_authority(){let mut c=fixture();let before=row(&c,7,11).unwrap();let mut input=edit();input["notebookId"]=json!(2);assert!(save_at(&mut c,&before,&input,&before).is_err());input=edit();input["userId"]=json!(12);assert!(save_at(&mut c,&before,&input,&before).is_err());assert_eq!(row(&c,7,11).unwrap()["content"],"old body");}
    #[test]fn automation_floating_note_dock_requires_saved_clean_baseline(){let c=fixture();let before=row(&c,7,11).unwrap();let mut state=baseline(&before);state["dirty"]=json!(false);state["saving"]=json!(false);assert!(validate_adoption(&before,&before,&state).is_ok());state["content"]=json!("unsaved");assert!(validate_adoption(&before,&before,&state).is_err());state=baseline(&before);state["dirty"]=json!(true);state["saving"]=json!(false);assert!(validate_adoption(&before,&before,&state).is_err());}
}
