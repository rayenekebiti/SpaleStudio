use serde_json::{json,Value};
use std::path::Path;

pub fn trusted_folders(offset:u64,limit:u64)->Result<Value,String>{
    if offset>10000||!(1..=200).contains(&limit){return Err("Choose a trusted-folder page of 1-200 records".into());}
    let uid=crate::data::current_user_id_existing()?.unwrap_or(-1);
    let conn=rusqlite::Connection::open_with_flags(crate::core::db_path(),rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY|rusqlite::OpenFlags::SQLITE_OPEN_NO_MUTEX).map_err(|_|"Existing trust database unavailable")?;
    let mut statement=conn.prepare(&format!("SELECT folder_path,trust_level,trusted_at FROM trusted_folders WHERE {} ORDER BY id LIMIT ?2 OFFSET ?3",crate::data::UID_SCOPE)).map_err(|_|"Trusted folders unavailable")?;
    let rows=statement.query_map(rusqlite::params![uid,(limit+1) as i64,offset as i64],|row|Ok((row.get::<_,String>(0)?,row.get::<_,String>(1)?,row.get::<_,String>(2)?))).map_err(|_|"Trusted folders unavailable")?;
    let mut folders=Vec::new();for row in rows{let(path,level,at)=row.map_err(|_|"Trusted folder metadata is invalid")?;if path.len()>2048||level.len()>64{return Err("Trusted folder metadata exceeds automation limits".into());}folders.push(json!({"path":path,"level":level,"trustedAt":crate::core::epoch_ms_public(&at)}));}
    let more=folders.len()>limit as usize;folders.truncate(limit as usize);
    Ok(json!({"scope":"app-existing-trust-metadata","folders":folders,"nextOffset":if more{Some(offset+limit)}else{None},"grantsChanged":false}))
}
fn key_presence(store:Option<&serde_json::Map<String,Value>>,exists:bool)->Value{
    let status=|key:&str|if let Some(store)=store{if store.get(key).and_then(Value::as_str).is_some_and(|s|!s.is_empty()){ "set" }else{"unset"}}else if exists{"unavailable"}else{"unset"};
    json!({"scope":"app-provider-key-presence","anthropic":status("spaleSecure:anthropicApiKey"),"openai":status("spaleSecure:openaiApiKey"),"valuesReturned":false,"securityStateCreated":false})
}
pub fn provider_keys()->Value{let exists=crate::core::secure_store_exists();let store=if exists{crate::core::read_secure_store_existing()}else{None};key_presence(store.as_ref(),exists)}
pub fn export_technical_history(path:&str,content:&str)->Result<Value,String>{
    if !crate::core::is_inside_trusted(path)||crate::automation::protected(path){return Err("Choose a new diagnostic export inside the trusted project".into());}
    export_technical_at(Path::new(path),content)
}
fn export_technical_at(path:&Path,content:&str)->Result<Value,String>{
    use std::io::Write;
    if path.extension().and_then(|v|v.to_str())!=Some("json")||content.len()>4*1024*1024{return Err("Technical history export requires a new .json file of at most 4 MiB".into());}
    let value:Value=serde_json::from_str(content).map_err(|_|"Invalid technical-history JSON")?;
    if value["schema"]!=1||!value["events"].as_array().is_some_and(|v|v.len()<=10000){return Err("Unsupported technical-history snapshot".into());}
    let parent=path.parent().filter(|p|p.is_dir()).ok_or("Export parent must already exist")?;
    let _parents=crate::automation_browser::lock_directory(parent)?;
    let mut file=crate::automation_browser::create_new_file(path).map_err(|_|"Export target exists or cannot be created; existing files were kept")?;
    file.write_all(content.as_bytes()).and_then(|_|file.sync_all()).map_err(|_|"Export write failed; inspect the named partial file before retrying")?;
    Ok(json!({"exported":true,"path":path,"bytes":content.len(),"events":value["events"].as_array().unwrap().len(),"uploaded":false}))
}
#[cfg(test)]mod tests{
    use super::*;
    #[test]fn automation_metadata_projects_presence_without_values(){let store=json!({"spaleSecure:openaiApiKey":"fixture-private-value","sessionToken":"fixture-private-session"});let presence=key_presence(store.as_object(),true);assert_eq!(presence["openai"],"set");assert!(!presence.to_string().contains("private"));assert_eq!(key_presence(None,true)["openai"],"unavailable");assert_eq!(key_presence(None,false)["openai"],"unset");}
    #[cfg(windows)]#[test]fn automation_metadata_export_is_bounded_and_create_only(){let root=std::env::temp_dir().join(format!("spale-technical-export-{}",crate::core::new_uuid()));std::fs::create_dir(&root).unwrap();let path=root.join("history.json");let content=r#"{"schema":1,"events":[]}"#;export_technical_at(&path,content).unwrap();assert!(export_technical_at(&path,content).is_err());assert_eq!(std::fs::read_to_string(&path).unwrap(),content);assert!(export_technical_at(&root.join("bad.json"),"{broken").is_err());assert!(!root.join("bad.json").exists());std::fs::remove_dir_all(root).unwrap();}
}
