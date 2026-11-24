use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};
use std::path::Path;
use std::sync::Mutex;

pub(crate) static WRITE_LOCK: Mutex<()> = Mutex::new(());
const PAGE_BYTES: usize = 512 * 1024;

pub(crate) fn open(path: &Path) -> Result<Connection, String> {
    if let Some(parent) = path.parent() { std::fs::create_dir_all(parent).map_err(|e| e.to_string())?; }
    let conn = Connection::open(path).map_err(|e| e.to_string())?;
    conn.busy_timeout(std::time::Duration::from_secs(5)).map_err(|e| e.to_string())?;
    conn.execute_batch("PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA cache_size=-2048;
      PRAGMA temp_store=FILE;
      CREATE TABLE IF NOT EXISTS hidden_swarms(project TEXT NOT NULL,workspace TEXT NOT NULL,PRIMARY KEY(project,workspace));
      CREATE TABLE IF NOT EXISTS workflow_receipts(request_id TEXT PRIMARY KEY,project TEXT NOT NULL,workspace TEXT NOT NULL,incarnation INTEGER NOT NULL,committed_at INTEGER NOT NULL,receipt TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS workflow_receipts_scope ON workflow_receipts(project,workspace,incarnation,committed_at);
      CREATE TABLE IF NOT EXISTS delivery_receipts(scope TEXT NOT NULL,key TEXT NOT NULL,PRIMARY KEY(scope,key));
      CREATE TABLE IF NOT EXISTS swarms(project TEXT NOT NULL,workspace TEXT NOT NULL,record TEXT NOT NULL,metadata TEXT NOT NULL,PRIMARY KEY(project,workspace));
      CREATE TABLE IF NOT EXISTS messages(seq INTEGER PRIMARY KEY AUTOINCREMENT,project TEXT NOT NULL,workspace TEXT NOT NULL,id TEXT NOT NULL,payload TEXT NOT NULL,UNIQUE(project,workspace,id));
      CREATE INDEX IF NOT EXISTS swarm_messages_page ON messages(project,workspace,seq DESC);").map_err(|e| e.to_string())?;
    Ok(conn)
}

fn name_clash(tx: &Connection, project: &str, ws: &str, name: &str) -> Result<Option<String>, String> {
    let mut stmt = tx.prepare("SELECT workspace,COALESCE(json_extract(metadata,'$.name'),'') FROM swarms s WHERE project=?1 AND workspace<>?2
      AND NOT EXISTS(SELECT 1 FROM hidden_swarms h WHERE h.project=s.project AND h.workspace=s.workspace)").map_err(|e| e.to_string())?;
    let others = stmt.query_map(params![project, ws], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
        .map_err(|e| e.to_string())?.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())?;
    Ok(crate::entity_names::taken(&others, name, None).map(|(id, _)| id.clone()))
}

fn owned_record(ws: &str, record: &Value) -> Result<(), String> {
    let owner = crate::entity_names::owner_key("swarm", ws);
    if record["workspaceId"].as_str() != Some(ws) || record.get("ownerKey").is_some_and(|k| !k.is_null() && k.as_str() != Some(owner.as_str())) {
        crate::logline(&format!("[swarm-history] refused {owner}: the saved record belongs to {} / {}",
            record["workspaceId"], record.get("ownerKey").unwrap_or(&Value::Null)));
        return Err("This saved Swarm history belongs to something else, so it was not opened.".into());
    }
    Ok(())
}

fn identity(input: &Value, key: &str) -> Result<String, String> {
    let value = input.get(key).and_then(Value::as_str).unwrap_or("");
    if value.len() > 512 || (key == "workspaceId" && value.is_empty()) { return Err(format!("Invalid {key}")); }
    Ok(value.to_owned())
}

fn append(conn: &Connection, project: &str, ws: &str, msg: &Value) -> Result<(), String> {
    if msg.get("historyLarge").and_then(Value::as_bool) == Some(true) { return Ok(()); }
    let id = msg.get("id").and_then(Value::as_str).filter(|s| !s.is_empty() && s.len() <= 512).ok_or("Message has no valid ID")?;
    if msg.get("workspaceId").and_then(Value::as_str).is_some_and(|s| s != ws) { return Err("Message workspace mismatch".into()); }
    conn.execute("INSERT INTO messages(project,workspace,id,payload) VALUES(?1,?2,?3,?4)
      ON CONFLICT(project,workspace,id) DO UPDATE SET payload=excluded.payload", params![project,ws,id,msg.to_string()]).map_err(|e| e.to_string())?;
    Ok(())
}


pub(crate) fn metadata(record:&Value)->Value {
    let mut out=json!({"historyCold":true,"historyIdentityVersion":1,"messages":[],"goals":[],"tasks":[],"planEventIds":[],"removedTaskIds":[],"supportingKnowledge":[],"selectedSkills":[]});
    for key in ["workspaceId","projectId","rootPath","status","createdAt","completedAt","shape","boardProjectId","ownerKey"] {
        if let Some(value)=record.get(key) {out[key]=value.clone();}
    }
    for (key,limit) in [("name",256),("goal",2000)] {
        out[key]=json!(record[key].as_str().unwrap_or("").chars().take(limit).collect::<String>());
    }
    if let Some(goals)=record["goals"].as_array() {
        let mut ranked:Vec<_>=goals.iter().enumerate().map(|(i,g)| {
            let at=g["revisions"].as_array().and_then(|rs|rs.iter().filter_map(|r|r["timestamp"].as_u64()).max())
                .unwrap_or_else(||g["updatedAt"].as_u64().unwrap_or(0));
            (i,at)
        }).collect();
        ranked.sort_by_key(|(i,at)|(*at,*i));
        let selected:Vec<_>=ranked.iter().rev().take(20).map(|(i,_)|*i).collect();
        out["historyGoalsTruncated"]=json!(goals.len()>20 || goals.iter().any(|g|g["revisions"].as_array().map_or(false,|r|r.len()>20)));
        out["goals"]=json!(goals.iter().enumerate().filter(|(i,_)|selected.contains(i)).map(|(_,goal)| {
            let mut light=json!({});
            for key in ["id","workspaceId","status","createdAt","updatedAt"] {
                if let Some(value)=goal.get(key) {light[key]=value.clone();}
            }
            for key in ["title","createdBy","updatedBy"] {
                if let Some(value)=goal[key].as_str() {light[key]=json!(value.chars().take(240).collect::<String>());}
            }
            if let Some(revisions)=goal["revisions"].as_array() {
                light["revisions"]=json!(revisions.iter().skip(revisions.len().saturating_sub(20)).map(|revision| {
                    let mut r=json!({});
                    for key in ["timestamp","created"] {if let Some(value)=revision.get(key) {r[key]=value.clone();}}
                    for key in ["eventId","title","actorLabel"] {
                        if let Some(value)=revision[key].as_str() {r[key]=json!(value.chars().take(240).collect::<String>());}
                    }
                    r
                }).collect::<Vec<_>>());
            }
            light
        }).collect::<Vec<_>>());
    }
    out["historyTaskCount"]=json!(record["tasks"].as_array().map_or(0,Vec::len));
    out["agents"]=json!(record["agents"].as_array().map(|agents|agents.iter().map(|agent|{
        let mut light=json!({});
        for key in ["id","workspaceId","role","agentType","status","sessionId","nativeSessionId","lastSessionId","lastActivityAt","startedAt","createdAt","finishedAt","paneId","autoApprove","launchMode","scheduling","archiveId","historyKey","historyOwner","sessionSuspended"] {
            if let Some(value)=agent.get(key) {light[key]=value.clone();}
        }
        light["label"]=json!(agent["label"].as_str().unwrap_or("").chars().take(160).collect::<String>());
        light
    }).collect::<Vec<_>>()).unwrap_or_default());
    out
}

fn run(path: &Path, op: &str, mut input: Value) -> Result<Value, String> {
    let _lock = WRITE_LOCK.lock().map_err(|_| "History writer unavailable")?;
    let mut conn = open(path)?;
    let project = identity(&input,"projectId")?;
    if op == "list" {
        let offset = input["offset"].as_u64().unwrap_or(0).min(i64::MAX as u64) as i64;
        let mut stmt = conn.prepare("SELECT metadata,EXISTS(SELECT 1 FROM hidden_swarms h WHERE h.project=s.project AND h.workspace=s.workspace),
          CASE WHEN json_extract(metadata,'$.historyIdentityVersion')=1 THEN '[]' ELSE
            (SELECT json_group_array(json_object('id',json_extract(a.value,'$.id'),
              'archiveId',json_extract(a.value,'$.archiveId'),'historyKey',json_extract(a.value,'$.historyKey'),
              'historyOwner',json_extract(a.value,'$.historyOwner'),'sessionSuspended',json_extract(a.value,'$.sessionSuspended')))
             FROM json_each(s.record,'$.agents') a) END,workspace
          FROM swarms s WHERE project=?1 ORDER BY workspace LIMIT 101 OFFSET ?2").map_err(|e| e.to_string())?;
        let rows = stmt.query_map(params![project,offset], |r| Ok((r.get::<_,String>(0)?,r.get::<_,bool>(1)?,r.get::<_,String>(2)?,r.get::<_,String>(3)?))).map_err(|e|e.to_string())?;
        let mut records = Vec::new();let mut bytes=0;let mut more=false;let mut seen=0i64;
        for row in rows {
            let (raw,hidden,identities,workspace)=row.map_err(|e|e.to_string())?;
            let row_bytes=raw.len()+identities.len();
            if records.len()>=100 || (!records.is_empty()&&bytes+row_bytes>PAGE_BYTES) {more=true;break;}
            seen+=1;
            let mut value:Value=serde_json::from_str(&raw).map_err(|e|e.to_string())?;
            if owned_record(&workspace,&value).is_err() {continue;}
            let identities:Vec<Value>=serde_json::from_str(&identities).map_err(|e|e.to_string())?;
            if let Some(agents)=value["agents"].as_array_mut() {
                for agent in agents {
                    if let Some(identity)=identities.iter().find(|v|v["id"]==agent["id"]) {
                        for key in ["archiveId","historyKey","historyOwner","sessionSuspended"] {
                            if !identity[key].is_null() {agent[key]=identity[key].clone();}
                        }
                    }
                }
            }
            if hidden {value["historyForgotten"]=json!(true);}
            bytes+=row_bytes;records.push(value);
        }
        return Ok(json!({"ok":true,"nextOffset":offset+seen,"records":records,"more":more}));
    }
    if op == "unseen" || op == "ack" {
        let scope=input["scope"].as_str().filter(|s|s.len()<=4096).ok_or("Invalid receipt scope")?;
        let keys=input["keys"].as_array().filter(|a|a.len()<=64).ok_or("Receipt batch exceeds 64")?;
        let tx=conn.transaction().map_err(|e|e.to_string())?;
        let mut unseen=Vec::new();
        for key in keys {
            let key=key.as_str().filter(|s|s.len()<=4096).ok_or("Invalid receipt key")?;
            if op=="ack" {tx.execute("INSERT OR IGNORE INTO delivery_receipts(scope,key) VALUES(?1,?2)",params![scope,key]).map_err(|e|e.to_string())?;}
            else {
                let exists:bool=tx.query_row("SELECT EXISTS(SELECT 1 FROM delivery_receipts WHERE scope=?1 AND key=?2)",params![scope,key],|r|r.get(0)).map_err(|e|e.to_string())?;
                if !exists {unseen.push(key.to_owned());}
            }
        }
        tx.commit().map_err(|e|e.to_string())?;
        return Ok(json!({"ok":true,"keys":unseen}));
    }
    let ws = identity(&input,"workspaceId")?;
    match op {
        "forget" => {
            conn.execute("INSERT OR IGNORE INTO hidden_swarms(project,workspace) VALUES(?1,?2)",params![project,ws]).map_err(|e|e.to_string())?;
            Ok(json!({"ok":true}))
        },
        "put" => {
            let hidden:bool=conn.query_row("SELECT EXISTS(SELECT 1 FROM hidden_swarms WHERE project=?1 AND workspace=?2)",params![project,ws],|r|r.get(0)).map_err(|e|e.to_string())?;
            if hidden && input["allowForgotten"].as_bool()!=Some(true) {return Ok(json!({"ok":true,"hidden":true}));}
            let mut record = input.get_mut("record").filter(|r|r.is_object()).map(Value::take).ok_or("Missing record")?;
            if record["workspaceId"].as_str() != Some(ws.as_str()) { return Err("Record workspace mismatch".into()); }
            let tx = conn.transaction().map_err(|e|e.to_string())?;
            let previous:Option<String>=tx.query_row("SELECT record FROM swarms WHERE project=?1 AND workspace=?2",params![project,ws],|r|r.get(0)).optional().map_err(|e|e.to_string())?;
            let mut previous_name:Option<String>=None;
            if let Some(previous)=previous {
                let old:Value=serde_json::from_str(&previous).map_err(|e|e.to_string())?;
                if old["createdAt"]==record["createdAt"] && !old["workflowRevision"].is_null() && old["workflowRevision"]!=record["workflowRevision"] {
                    return Err("workflow_revision_conflict".into());
                }
                if !hidden {previous_name=Some(old["name"].as_str().unwrap_or("").to_owned());}
            }
            let name=record["name"].as_str().unwrap_or("").to_owned();
            let renamed=previous_name.as_deref().is_none_or(|old|crate::entity_names::name_key(old)!=crate::entity_names::name_key(&name));
            if renamed && input["legacyImport"].as_bool()!=Some(true) {
                if let Some(other)=name_clash(&tx,&project,&ws,&name)? {
                    crate::logline(&format!("[swarm-history] refused swarm:{ws}: swarm:{other} in its project already has that name"));
                    return Err(crate::entity_names::duplicate_message("Swarm",&name));
                }
            }
            record["ownerKey"]=json!(crate::entity_names::owner_key("swarm",&ws));
            if let Some(messages) = record.get("messages").and_then(Value::as_array) {
                for message in messages { append(&tx,&project,&ws,message)?; }
            }
            record["messages"] = json!([]);
            record.as_object_mut().unwrap().remove("historyCold");
            let metadata=metadata(&record);
            tx.execute("DELETE FROM hidden_swarms WHERE project=?1 AND workspace=?2",params![project,ws]).map_err(|e|e.to_string())?;
            tx.execute("INSERT INTO swarms(project,workspace,record,metadata) VALUES(?1,?2,?3,?4)
              ON CONFLICT(project,workspace) DO UPDATE SET record=excluded.record,metadata=excluded.metadata",params![project,ws,record.to_string(),metadata.to_string()]).map_err(|e|e.to_string())?;
            tx.commit().map_err(|e|e.to_string())?;
            Ok(json!({"ok":true}))
        },
        "import" => {
            let messages=input["messages"].as_array().filter(|a|a.len()<=100).ok_or("Invalid legacy import batch")?;
            let tx=conn.transaction().map_err(|e|e.to_string())?;
            for msg in messages {
                let id=msg["id"].as_str().filter(|id|!id.is_empty()&&id.len()<=512).ok_or("Invalid legacy message ID")?;
                if msg.get("workspaceId").and_then(Value::as_str).is_some_and(|s|s!=ws) {return Err("Message workspace mismatch".into());}
                tx.execute("INSERT OR IGNORE INTO messages(project,workspace,id,payload) VALUES(?1,?2,?3,?4)",params![project,ws,id,msg.to_string()]).map_err(|e|e.to_string())?;
            }
            tx.commit().map_err(|e|e.to_string())?;Ok(json!({"ok":true}))
        },
        "append" => {
            let message=input.get("message").ok_or("Missing message")?;
            let id=message["id"].as_str().ok_or("Missing message ID")?;
            let exists:bool=conn.query_row("SELECT EXISTS(SELECT 1 FROM messages WHERE project=?1 AND workspace=?2 AND id=?3)",params![project,ws,id],|r|r.get(0)).map_err(|e|e.to_string())?;
            if !exists { append(&conn,&project,&ws,message)?; }
            Ok(json!({"ok":true,"inserted":!exists}))
        },
        "load" => {
            let raw = conn.query_row("SELECT record FROM swarms WHERE project=?1 AND workspace=?2",params![project,ws],|r|r.get::<_,String>(0)).optional().map_err(|e|e.to_string())?;
            let record=raw.map(|s|serde_json::from_str::<Value>(&s)).transpose().map_err(|e|e.to_string())?;
            if let Some(record)=&record {owned_record(&ws,record)?;}
            Ok(json!({"ok":true,"record":record}))
        },
        "messages" => {
            let before = input["before"].as_i64().unwrap_or(i64::MAX);
            let limit = input["limit"].as_u64().unwrap_or(100).clamp(1,100) as i64;
            let mut stmt = conn.prepare("SELECT seq,payload FROM messages WHERE project=?1 AND workspace=?2 AND seq<?3 ORDER BY seq DESC LIMIT ?4").map_err(|e|e.to_string())?;
            let rows = stmt.query_map(params![project,ws,before,limit+1], |r|Ok((r.get::<_,i64>(0)?,r.get::<_,String>(1)?))).map_err(|e|e.to_string())?;
            let mut messages=Vec::new(); let mut bytes=0; let mut cursor=None; let mut more=false;
            for row in rows {
                let (seq,raw)=row.map_err(|e|e.to_string())?;
                if messages.len() >= limit as usize || (!messages.is_empty() && bytes+raw.len()>PAGE_BYTES) { more=true; break; }
                let mut value:Value=serde_json::from_str(&raw).map_err(|e|e.to_string())?;
                foreign_message(&ws,&value)?;
                if raw.len()>PAGE_BYTES {
                    if let Some(body)=value["content"].as_str() { let preview:String=body.chars().take(2000).collect(); value["content"]=json!(preview); }
                    value["historyLarge"]=json!(true);
                }
                bytes+=value.to_string().len(); cursor=Some(seq); messages.push(value);
            }
            messages.reverse();
            let count:i64=conn.query_row("SELECT count(*) FROM messages WHERE project=?1 AND workspace=?2",params![project,ws],|r|r.get(0)).map_err(|e|e.to_string())?;
            Ok(json!({"ok":true,"messages":messages,"before":cursor,"more":more,"count":count}))
        },
        "message" => {
            let id=identity(&input,"id")?;
            let raw=conn.query_row("SELECT payload FROM messages WHERE project=?1 AND workspace=?2 AND id=?3",params![project,ws,id],|r|r.get::<_,String>(0)).optional().map_err(|e|e.to_string())?;
            let message=raw.map(|s|serde_json::from_str::<Value>(&s)).transpose().map_err(|e|e.to_string())?;
            if let Some(message)=&message {foreign_message(&ws,message)?;}
            Ok(json!({"ok":true,"message":message}))
        },
        _=>Err("Unknown swarm history operation".into())
    }
}

fn foreign_message(ws:&str,message:&Value)->Result<(),String> {
    match message.get("workspaceId").and_then(Value::as_str) {
        Some(owner) if owner!=ws => {
            crate::logline(&format!("[swarm-history] refused swarm:{ws}: a saved message belongs to swarm:{owner}"));
            Err("This saved Swarm history belongs to something else, so it was not opened.".into())
        }
        _ => Ok(()),
    }
}

pub fn handle(op: &str, input: Value) -> Value {
    let path=crate::core::user_data_path().join("swarm-history.sqlite");
    run(&path,op,input).unwrap_or_else(|error|json!({"ok":false,"error":error}))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn saved_history_survives_fresh_process_without_webview_storage() {
        const TEST: &str = "swarm_history::tests::saved_history_survives_fresh_process_without_webview_storage";
        if let Ok(phase)=std::env::var("SPALE_TEST_CACHE_PHASE") {
            let root=crate::core::user_data_path();
            let manifest=root.join("fixture-identities.json");
            if phase=="write" {
                crate::schema::ensure_app_database().unwrap();
                let archive=crate::terminal_archive::Archive::create("t-fixture", "Durable shell", 80, 24).unwrap();
                archive.output("CACHE_INDEPENDENT_OUTPUT\r\n").unwrap();
                archive.finish();
                let status=archive.flush().unwrap();
                assert!(status.closed && status.durable_seq==status.written_seq);
                crate::session_history::register(archive.id(),"t-fixture","terminal","Durable shell","D:\\fixture").unwrap();
                crate::terminal_continuity::record_start("durable-key",None,archive.id()).unwrap();
                crate::data::add_history(&json!({"command":"echo durable-command","cwd":"D:\\fixture","terminalId":"durable-key","timestamp":1,"source":"terminal"}));
                assert_eq!(crate::data::get_history_for_terminal("durable-key",100)[0]["command"],"echo durable-command");
                let workspace=crate::workspace::save(&json!({"name":"Durable Space","projectId":"fixture-project","gridState":{
                    "terminals":[{"type":"terminal","name":"Durable shell","historyKey":"durable-key","archiveId":archive.id()}]}}));
                assert!(workspace.as_str().is_some());
                for ws in ["current","legacy"] {
                    let record=json!({"workspaceId":ws,"projectId":"fixture-project","name":"Durable Swarm","goal":"Keep progress","status":"idle","createdAt":1,
                      "agents":[{"id":"agent","workspaceId":ws,"label":"Agent","role":"builder","agentType":"codex","status":"idle",
                        "historyKey":"agent-key","historyOwner":"immutable-owner","archiveId":archive.id(),"nativeSessionId":"exact-provider-id",
                        "sessionSuspended":{"status":"idle","at":2}},
                        {"id":"stopped","workspaceId":ws,"label":"Stopped","agentType":"codex","status":"done"}],
                      "messages":[{"id":"m","workspaceId":ws,"content":"Durable complete conversation"}],"tasks":[{"id":"task","status":"building"}],"goals":[]});
                    run(&root.join("swarm-history.sqlite"),"put",json!({"projectId":"fixture-project","workspaceId":ws,"record":record,"legacyImport":ws=="legacy"})).unwrap();
                }
                let db=open(&root.join("swarm-history.sqlite")).unwrap();
                assert_eq!(db.query_row("PRAGMA synchronous",[],|r|r.get::<_,i64>(0)).unwrap(),2);
                db.execute("UPDATE swarms SET metadata=json_remove(metadata,'$.historyIdentityVersion','$.agents[0].historyKey','$.agents[0].historyOwner','$.agents[0].archiveId','$.agents[0].sessionSuspended') WHERE workspace='legacy'",[]).unwrap();
                std::fs::write(&manifest,json!({"workspaceId":workspace,"archiveId":archive.id()}).to_string()).unwrap();
                for cache in ["Code Cache","GPUCache","Local Storage"] {
                    std::fs::create_dir_all(root.join(cache)).unwrap();
                    std::fs::write(root.join(cache).join("fixture.cache"),b"disposable browser data").unwrap();
                }
                return;
            }
            assert_eq!(phase,"read");
            for cache in ["Code Cache","GPUCache","Local Storage"] {assert!(!root.join(cache).exists());}
            let identity:Value=serde_json::from_slice(&std::fs::read(&manifest).unwrap()).unwrap();
            let workspace=crate::workspace::load(identity["workspaceId"].as_str().unwrap());
            assert_eq!(workspace["gridState"]["terminals"][0]["historyKey"],"durable-key");
            assert_eq!(workspace["gridState"]["terminals"][0]["archiveId"],identity["archiveId"]);
            let continuation=crate::terminal_continuity::resolve("durable-key",None).unwrap();
            assert_eq!(continuation["latestArchiveId"],identity["archiveId"]);
            let output=crate::terminal_archive::read(identity["archiveId"].as_str().unwrap(),0,256*1024).unwrap();
            assert!(output.to_string().contains("CACHE_INDEPENDENT_OUTPUT"));
            assert_eq!(crate::data::get_history_for_terminal("durable-key",100)[0]["command"],"echo durable-command");
            let path=root.join("swarm-history.sqlite");
            let list=run(&path,"list",json!({"projectId":"fixture-project"})).unwrap();
            assert_eq!(list["records"].as_array().unwrap().len(),2);
            for record in list["records"].as_array().unwrap() {
                assert_eq!(record["status"],"idle");
                let agent=&record["agents"][0];
                assert_eq!(agent["historyKey"],"agent-key");assert_eq!(agent["historyOwner"],"immutable-owner");
                assert_eq!(agent["archiveId"],identity["archiveId"]);assert_eq!(agent["nativeSessionId"],"exact-provider-id");
                assert_eq!(agent["sessionSuspended"],json!({"status":"idle","at":2}));
                assert_eq!(record["agents"][1]["status"],"done");assert!(record["agents"][1].get("sessionSuspended").is_none());
                let input=json!({"projectId":"fixture-project","workspaceId":record["workspaceId"]});
                assert_eq!(run(&path,"load",input.clone()).unwrap()["record"]["tasks"][0]["status"],"building");
                assert_eq!(run(&path,"messages",input).unwrap()["messages"][0]["content"],"Durable complete conversation");
            }
            return;
        }
        let fixture=std::env::temp_dir().join(format!("spale-cache-durability-{}",crate::core::new_uuid()));
        std::fs::create_dir_all(&fixture).unwrap();
        for phase in ["write","read"] {
            if phase=="read" {
                let root=fixture.join("roaming/spalestudio-contest");
                for cache in ["Code Cache","GPUCache","Local Storage"] {
                    let dir=root.join(cache);
                    assert!(dir.starts_with(&fixture));
                    std::fs::remove_file(dir.join("fixture.cache")).unwrap();
                    std::fs::remove_dir(dir).unwrap();
                }
            }
            let output=std::process::Command::new(std::env::current_exe().unwrap())
                .args(["--exact",TEST,"--nocapture","--test-threads=1"])
                .env("SPALE_TEST_CACHE_PHASE",phase).env("APPDATA",fixture.join("roaming"))
                .env("LOCALAPPDATA",fixture.join("local")).env("USERPROFILE",fixture.join("user"))
                .output().unwrap();
            assert!(output.status.success(),"{phase}: {}\n{}",String::from_utf8_lossy(&output.stdout),String::from_utf8_lossy(&output.stderr));
        }
        println!("fresh-process durability fixture: {}",fixture.display());
    }

    #[test]
    fn goal_history_index_is_bounded_and_full_record_is_preserved() {
        let path=std::env::temp_dir().join(format!("spale-goals-{}-{}.sqlite",std::process::id(),std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()));
        let goals:Vec<_>=(0..25).map(|i|json!({"id":format!("g{i}"),"workspaceId":"w","title":"t".repeat(500),"status":"active","createdAt":i,"updatedAt":i,
            "revisions":(0..25).map(|j|json!({"eventId":format!("e{i}-{j}"),"title":"r".repeat(500),"timestamp":i*100+j,"actorLabel":"Operator","created":j==0})).collect::<Vec<_>>() })).collect();
        let record=json!({"workspaceId":"w","goal":"Latest","goals":goals,"agents":[],"tasks":[],"messages":[]});
        run(&path,"put",json!({"projectId":"p","workspaceId":"w","record":record})).unwrap();
        let list=run(&path,"list",json!({"projectId":"p"})).unwrap();
        let cold=&list["records"][0];
        assert_eq!(cold["goals"].as_array().unwrap().len(),20);
        assert_eq!(cold["goals"][0]["id"],"g5");
        assert_eq!(cold["goals"][0]["revisions"].as_array().unwrap().len(),20);
        assert_eq!(cold["goals"][0]["revisions"][0]["eventId"],"e5-5");
        assert_eq!(cold["goals"][0]["revisions"][0]["title"].as_str().unwrap().len(),240);
        assert_eq!(cold["historyGoalsTruncated"],true);
        let loaded=run(&path,"load",json!({"projectId":"p","workspaceId":"w"})).unwrap();
        assert_eq!(loaded["record"]["goals"].as_array().unwrap().len(),25);
        assert_eq!(loaded["record"]["goals"][0]["revisions"].as_array().unwrap().len(),25);
        assert_eq!(loaded["record"]["goals"][0]["revisions"][0]["title"].as_str().unwrap().len(),500);
        assert_eq!(metadata(&json!({"workspaceId":"old"}))["goals"],json!([]));
        std::fs::remove_file(path).unwrap();
    }
    #[test]
    fn history_is_durable_idempotent_scoped_and_paged() {
        let path=std::env::temp_dir().join(format!("spale-history-{}-{}.sqlite",std::process::id(),std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()));
        let record=json!({"workspaceId":"w","messages":[{"id":"m","workspaceId":"w","content":"hello λ"}],"tasks":[],"agents":[]});
        let input=json!({"projectId":"p","workspaceId":"w","record":record});
        assert!(run(&path,"put",input.clone()).is_ok()); assert!(run(&path,"put",input).is_ok());
        let page=run(&path,"messages",json!({"projectId":"p","workspaceId":"w"})).unwrap();
        assert_eq!(page["count"],1); assert_eq!(page["messages"][0]["content"],"hello λ");
        assert_eq!(run(&path,"messages",json!({"projectId":"other","workspaceId":"w"})).unwrap()["count"],0);
        assert_eq!(run(&path,"list",json!({"projectId":"p"})).unwrap()["records"][0]["historyCold"],true);
        let duplicate=run(&path,"append",json!({"projectId":"p","workspaceId":"w","message":{"id":"m","workspaceId":"w","content":"stale overwrite"}})).unwrap();
        assert_eq!(duplicate["inserted"],false);

        assert_eq!(run(&path,"unseen",json!({"scope":"plan/p/w","keys":["a","b"]})).unwrap()["keys"],json!(["a","b"]));
        run(&path,"ack",json!({"scope":"plan/p/w","keys":["a"]})).unwrap();
        assert_eq!(run(&path,"unseen",json!({"scope":"plan/p/w","keys":["a","b"]})).unwrap()["keys"],json!(["b"]));
        assert_eq!(run(&path,"unseen",json!({"scope":"plan/other/w","keys":["a"]})).unwrap()["keys"],json!(["a"]));
        run(&path,"import",json!({"projectId":"p","workspaceId":"w","messages":[{"id":"m","content":"stale legacy overwrite"}]})).unwrap();
        assert_eq!(run(&path,"message",json!({"projectId":"p","workspaceId":"w","id":"m"})).unwrap()["message"]["content"],"hello \u{3bb}");
        let large="x".repeat(PAGE_BYTES+10);
        assert_eq!(run(&path,"append",json!({"projectId":"p","workspaceId":"w","message":{"id":"large","workspaceId":"w","content":large}})).unwrap()["inserted"],true);
        let page=run(&path,"messages",json!({"projectId":"p","workspaceId":"w"})).unwrap();
        assert_eq!(page["messages"][1]["historyLarge"],true);
        assert_eq!(run(&path,"message",json!({"projectId":"p","workspaceId":"w","id":"large"})).unwrap()["message"]["content"].as_str().unwrap().len(),PAGE_BYTES+10);
        run(&path,"forget",json!({"projectId":"p","workspaceId":"w"})).unwrap();
        assert_eq!(run(&path,"list",json!({"projectId":"p"})).unwrap()["records"][0]["historyForgotten"],true);
        assert_eq!(run(&path,"messages",json!({"projectId":"p","workspaceId":"w"})).unwrap()["count"],2);
        assert_eq!(run(&path,"put",json!({"projectId":"p","workspaceId":"w","record":{"workspaceId":"w"}})).unwrap()["hidden"],true);
        let light=metadata(&json!({"workspaceId":"w","name":"s","goal":"g".repeat(9000),"roleBrief":"secret","agents":[{"id":"a","label":"Agent","roleBrief":"large role","resourceCheckpoint":"large checkpoint"}],"tasks":[{}],"skillOverrides":{"a":"large"}}));
        assert_eq!(light["goal"].as_str().unwrap().len(),2000);
        assert!(light.get("skillOverrides").is_none());
        assert!(light["agents"][0].get("resourceCheckpoint").is_none());
        assert_eq!(light["historyTaskCount"],1);
        let _=std::fs::remove_file(path);
    }

    fn temp_db(tag:&str)->std::path::PathBuf {
        std::env::temp_dir().join(format!("spale-{tag}-{}-{}.sqlite",std::process::id(),crate::core::new_uuid()))
    }
    fn swarm(ws:&str,name:&str,message:&str)->Value {
        json!({"workspaceId":ws,"name":name,"createdAt":1,"agents":[],"tasks":[],"goals":[],
          "messages":[{"id":format!("{ws}-m"),"workspaceId":ws,"content":message}]})
    }

    #[test]
    fn swarm_names_are_unique_per_project_but_old_duplicates_keep_saving() {
        let path=temp_db("swarm-names");
        let put=|ws:&str,name:&str,extra:Value|{
            let mut input=json!({"projectId":"p","workspaceId":ws,"record":swarm(ws,name,"m")});
            if let Some(o)=extra.as_object() {for (k,v) in o {input[k]=v.clone();}}
            run(&path,"put",input)
        };
        put("one","spalestudio",json!({})).unwrap();
        let refused=put("two"," SpaleStudio ",json!({})).unwrap_err();
        assert_eq!(refused,"A Swarm named \"SpaleStudio\" already exists.");
        put("two","Other",json!({})).unwrap();
        assert!(put("two","SPALESTUDIO",json!({})).is_err(),"a rename to a taken name is refused");
        put("two","other",json!({})).unwrap();
        put("one","spalestudio",json!({})).unwrap();
        run(&path,"put",json!({"projectId":"q","workspaceId":"three","record":swarm("three","spalestudio","m")})).unwrap();
        put("legacy-a","Legacy",json!({"legacyImport":true})).unwrap();
        put("legacy-b","legacy",json!({"legacyImport":true})).unwrap();
        put("legacy-b","legacy",json!({})).unwrap();
        run(&path,"forget",json!({"projectId":"p","workspaceId":"one"})).unwrap();
        put("four","spalestudio",json!({})).unwrap();
        let _=std::fs::remove_file(path);
    }

    #[test]
    fn a_swarm_never_opens_another_swarms_record_or_messages() {
        let path=temp_db("swarm-owner");
        run(&path,"put",json!({"projectId":"p","workspaceId":"a","record":swarm("a","Twin","history of A")})).unwrap();
        run(&path,"put",json!({"projectId":"p","workspaceId":"b","record":swarm("b","Twin 2","history of B"),"legacyImport":true})).unwrap();
        for (ws,text) in [("a","history of A"),("b","history of B")] {
            let input=json!({"projectId":"p","workspaceId":ws});
            let loaded=run(&path,"load",input.clone()).unwrap();
            assert_eq!(loaded["record"]["workspaceId"],ws);
            assert_eq!(loaded["record"]["ownerKey"],format!("swarm:{ws}"));
            let page=run(&path,"messages",input).unwrap();
            assert_eq!(page["messages"].as_array().unwrap().len(),1);
            assert_eq!(page["messages"][0]["content"],text);
        }
        let db=open(&path).unwrap();
        db.execute("UPDATE swarms SET record=(SELECT record FROM swarms WHERE workspace='a'),metadata=(SELECT metadata FROM swarms WHERE workspace='a') WHERE workspace='b'",[]).unwrap();
        db.execute("INSERT INTO messages(project,workspace,id,payload) VALUES('p','b','stolen',json_object('id','stolen','workspaceId','a','content','history of A'))",[]).unwrap();
        let refused=run(&path,"load",json!({"projectId":"p","workspaceId":"b"})).unwrap_err();
        assert!(refused.contains("belongs to something else"),"{refused}");
        assert!(run(&path,"messages",json!({"projectId":"p","workspaceId":"b"})).is_err());
        assert!(run(&path,"message",json!({"projectId":"p","workspaceId":"b","id":"stolen"})).is_err());
        let list=run(&path,"list",json!({"projectId":"p"})).unwrap();
        let listed:Vec<_>=list["records"].as_array().unwrap().iter().map(|r|r["workspaceId"].as_str().unwrap().to_owned()).collect();
        assert_eq!(listed,vec!["a".to_string()],"the swapped row is not listed under either id");
        assert_eq!(run(&path,"messages",json!({"projectId":"p","workspaceId":"a"})).unwrap()["messages"][0]["content"],"history of A");
        assert!(run(&path,"import",json!({"projectId":"p","workspaceId":"a","messages":[{"id":"x","workspaceId":"b"}]})).is_err());
        let _=std::fs::remove_file(path);
    }
}
