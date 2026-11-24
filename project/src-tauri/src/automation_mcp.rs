use super::{Map, Shape, Tool, Value, json};
use sha2::{Digest, Sha256};
use std::{fs::{File, OpenOptions}, io::Read, path::{Path, PathBuf}};

#[path="automation_mcp_probe.rs"] pub(crate) mod probe;

const LIMIT: usize = 1024 * 1024;
fn hash(bytes: &[u8]) -> String { Sha256::digest(bytes).iter().map(|b| format!("{b:02x}")).collect() }
fn private_witness(data:&[u8])->Result<String,String> {
    use hmac::{Hmac,KeyInit,Mac};use std::sync::OnceLock;
    static KEY:OnceLock<[u8;32]>=OnceLock::new();
    if KEY.get().is_none(){let mut key=[0u8;32];getrandom::fill(&mut key).map_err(|_|"Cannot bind private MCP configuration review")?;let _=KEY.set(key);}
    let mut mac=Hmac::<Sha256>::new_from_slice(KEY.get().ok_or("MCP review witness unavailable")?).map_err(|_|"Cannot bind MCP review")?;
    mac.update(b"spale-reviewed-mcp-v1\0");mac.update(data);Ok(mac.finalize().into_bytes().iter().map(|b|format!("{b:02x}")).collect())
}
fn private_revision(value:&Value)->Result<String,String>{private_witness(value.to_string().as_bytes())}
fn field<'a>(input: &'a Value, key: &str) -> Result<&'a str, String> { input[key].as_str().ok_or_else(||format!("Missing MCP {key}")) }
fn account() -> Result<String, String> { crate::automation::current_account_binding().ok_or("A verified Studio account is required for MCP configuration".into()) }
fn operation(name: &str) -> Option<&str> {
    match name.strip_suffix("_plan").unwrap_or(name) {
        "mcp_source_create" => Some("create"), "mcp_source_add" => Some("add"),
        "mcp_source_toggle" => Some("toggle"), "mcp_source_remove" => Some("remove"),
        "mcp_source_import" => Some("import"), "mcp_sync" => Some("sync"), _ => None,
    }
}
pub fn handles(name: &str) -> bool { operation(name).is_some() }
fn input_valid(name: &str, input: &Value) -> Result<(), String> {
    let mut keys=match operation(name).ok_or("Unknown MCP configuration operation")? {
        "create" => vec![], "add" => vec!["name","transport","command","args","url"],
        "toggle" => vec!["name","enabled"], "remove" => vec!["name"],
        "import"|"sync" => vec!["client","names"], _=>unreachable!(),
    };
    if !name.ends_with("_plan") { keys.push("expectedRevision"); }
    let object=input.as_object().ok_or("MCP arguments must be an object")?;
    if object.len()!=keys.len() || object.keys().any(|key|!keys.contains(&key.as_str())) { return Err("Unexpected or missing MCP configuration arguments".into()); }
    if keys.contains(&"expectedRevision") && !field(input,"expectedRevision").is_ok_and(|s|s.len()==64&&s.bytes().all(|b|b.is_ascii_hexdigit())) { return Err("Use the exact revision returned by this action's plan".into()); }
    Ok(())
}
fn valid_name(name:&str)->bool { !name.is_empty()&&name.len()<=128&&name.bytes().all(|b|b.is_ascii_alphanumeric()||b"._-".contains(&b)) }
fn names(input:&Value)->Result<Vec<String>,String> {
    let items=input["names"].as_array().filter(|a|!a.is_empty()&&a.len()<=20).ok_or("Select 1 through 20 exact MCP names")?;
    let mut out=Vec::new();for item in items { let name=item.as_str().filter(|s|valid_name(s)).ok_or("Invalid MCP name")?; if out.iter().any(|n|n==name){return Err("Duplicate MCP names are not allowed".into());} out.push(name.to_owned()); } Ok(out)
}
fn identity(file:&File,path:&Path,directory:bool)->Result<Value,String> {
    use std::os::windows::io::AsRawHandle;
    use windows::Win32::{Foundation::HANDLE,Storage::FileSystem::{GetFileInformationByHandle,BY_HANDLE_FILE_INFORMATION}};
    let metadata=file.metadata().map_err(|_|"Cannot inspect the reviewed MCP file")?;
    let mut info=BY_HANDLE_FILE_INFORMATION::default();
    unsafe{GetFileInformationByHandle(HANDLE(file.as_raw_handle()),&mut info)}.map_err(|_|"Cannot identify the reviewed MCP file")?;
    if metadata.is_dir()!=directory||(!directory&&!metadata.is_file())||info.dwFileAttributes&0x400!=0||(!directory&&info.nNumberOfLinks!=1){return Err("MCP paths must be regular local files and directories, without links or junctions".into());}
    let mut value=json!({"path":path,"identity":[info.dwVolumeSerialNumber,info.nFileIndexHigh,info.nFileIndexLow]});
    if !directory {value["bytes"]=json!(metadata.len());} Ok(value)
}
struct Snapshot { _parents:Vec<File>, file:Option<File>, path:PathBuf, text:String, metadata:Value }
fn snapshot(path:&Path,write:bool)->Result<Snapshot,String> {
    use std::os::windows::fs::OpenOptionsExt;
    let normalized=path.to_string_lossy().replace('\\',"/");
    if !path.is_absolute()||normalized.starts_with("//")||normalized[2..].contains(':') {return Err("MCP requires an absolute local fixed configuration path".into());}
    let parent=path.parent().filter(|p|p.is_dir()).ok_or("The selected MCP configuration parent must already exist; create its profile in the client first")?;
    let parents=crate::automation_browser::lock_directory(parent)?;
    let parent_id=identity(parents.last().ok_or("MCP directory identity unavailable")?,parent,true)?;
    let mut options=OpenOptions::new();options.read(true).share_mode(1).custom_flags(0x00200000);
    if write {options.access_mode(0x80000000|0x00010000);}
    let file=match options.open(path) {Ok(file)=>Some(file),Err(e) if e.kind()==std::io::ErrorKind::NotFound=>None,Err(_)=>return Err("The MCP configuration is busy or cannot be inspected".into())};
    let (metadata,text)=if let Some(file)=file.as_ref() {
        let id=identity(file,path,false)?;
        if id["bytes"].as_u64().unwrap_or(u64::MAX)>LIMIT as u64 {return Err("MCP configuration exceeds 1 MiB".into());}
        let mut bytes=Vec::new();file.take(LIMIT as u64+1).read_to_end(&mut bytes).map_err(|_|"Cannot read the held MCP configuration")?;
        if bytes.len()>LIMIT{return Err("MCP configuration exceeds 1 MiB".into());}
        let text=String::from_utf8(bytes).map_err(|_|"MCP configuration must be UTF-8")?;
        (json!({"path":path,"exists":true,"identity":id,"parent":parent_id,"witness":private_witness(text.as_bytes())?}),text)
    } else {(json!({"path":path,"exists":false,"parent":parent_id}),String::new())};
    Ok(Snapshot{_parents:parents,file,path:path.to_owned(),text,metadata})
}
fn document(text:&str)->Result<Map<String,Value>,String> {
    if text.trim().is_empty(){return Ok(Map::new());}
    serde_json::from_str::<Value>(&super::strip_jsonc(text.trim_start_matches('\u{feff}'))).ok().and_then(|v|v.as_object().cloned()).ok_or("Existing MCP JSON is invalid or is not an object".into())
}
fn servers(doc:&Map<String,Value>,key:&str)->Result<Map<String,Value>,String> {
    match doc.get(key){None=>Ok(Map::new()),Some(Value::Object(map)) if map.len()<=100=>Ok(map.clone()),Some(Value::Object(_))=>Err("MCP source exceeds 100 entries".into()),_=>Err("The MCP servers field must be an object".into())}
}
fn encode(doc:&Map<String,Value>)->Result<String,String> {
    let text=format!("{}\n",serde_json::to_string_pretty(doc).map_err(|_|"Cannot encode MCP configuration")?);
    if text.len()>LIMIT{return Err("Resulting MCP configuration exceeds 1 MiB".into());}Ok(text)
}
fn validate_entry(name:&str,entry:&Value)->Result<(),String> {
    if !valid_name(name){return Err("Only normal bounded MCP server names are supported".into());}
    super::validate_import_entry(name,entry).map_err(|_|"The selected MCP entry has unsupported fields or credential-bearing values; configure it in the existing Plugins/MCP UI")?;
    for key in ["env","headers"] {if entry.get(key).is_some_and(|v|v.as_object().is_none_or(|o|!o.is_empty())){return Err("Selected credential/environment references require the Plugins setup workflow; this adapter does not resolve or move secrets".into());}}
    if let Some(url)=entry.get("url").and_then(Value::as_str) {
        let url=url::Url::parse(url).map_err(|_|"Invalid MCP endpoint")?;
        if !matches!(url.scheme(),"http"|"https")||url.host_str().is_none()||!url.username().is_empty()||url.password().is_some()||url.query().is_some()||url.fragment().is_some()||entry.get("command").is_some()||entry.get("args").is_some()||entry.get("type").is_some_and(|v|v!="http") {return Err("Use one credential-free http(s) MCP endpoint without command, user info, query or fragment".into());}
    } else {
        if entry.get("type").is_some_and(|v|v!="stdio")||entry.get("command").and_then(Value::as_str).is_none_or(|s|s.is_empty()) {return Err("The selected MCP entry is not a supported native stdio command or HTTP transport".into());}
        let args=entry.get("args").and_then(Value::as_array).cloned().unwrap_or_default();
        if args.len()>32||args.iter().any(|a|a.as_str().is_none_or(|s|s.len()>2048||s.chars().any(char::is_control)||["-c","/c","-e","--eval","--command","-command","-encodedcommand","--encoded-command"].contains(&s.to_ascii_lowercase().as_str()))) {return Err("MCP arguments must be bounded literal arguments without shell/eval switches".into());}
    }
    Ok(())
}
struct Runtime { _parents:Vec<File>, _file:File, metadata:Value }
fn runtime(entry:&Value)->Result<Option<Runtime>,String> {
    if entry.get("url").is_some(){return Ok(None);}
    use std::os::windows::fs::OpenOptionsExt;
    let path=PathBuf::from(field(entry,"command")?);let stem=path.file_stem().and_then(|s|s.to_str()).unwrap_or("").to_ascii_lowercase();
    let wrappers=["cmd","command","powershell","pwsh","bash","sh","zsh","wsl","wscript","cscript","mshta","rundll32","regsvr32","node","nodejs","python","python3","py","ruby","perl","php","java","javaw","dotnet","npx","npm","pnpm","yarn","uv","uvx","deno","bun"];
    let normalized=path.to_string_lossy().replace('\\',"/");
    if !path.is_absolute()||normalized.starts_with("//")||normalized[2..].contains(':')||!path.extension().is_some_and(|v|v.eq_ignore_ascii_case("exe"))||wrappers.contains(&stem.as_str()) {return Err("This MCP adapter supports only an absolute native .exe, not shell/interpreter/package-runner commands; interpreted servers need a separate reviewed script/package workflow".into());}
    let parents=crate::automation_browser::lock_directory(path.parent().ok_or("MCP runtime parent unavailable")?)?;
    let mut file=OpenOptions::new().read(true).share_mode(1).custom_flags(0x00200000).open(&path).map_err(|_|"The selected installed MCP executable is missing or busy")?;
    let id=identity(&file,&path,false)?;
    if id["bytes"].as_u64().unwrap_or(u64::MAX)>64*1024*1024{return Err("MCP executable verification is limited to 64 MiB".into());}
    let mut hasher=Sha256::new();let mut buf=[0u8;65536];let mut total=0;let mut prefix=Vec::new();loop{let n=file.read(&mut buf).map_err(|_|"Cannot verify MCP executable")?;if n==0{break;}if prefix.is_empty(){prefix.extend_from_slice(&buf[..n.min(2)]);}total+=n;if total>64*1024*1024{return Err("MCP executable verification is limited to 64 MiB".into());}hasher.update(&buf[..n]);}
    if prefix!=b"MZ"{return Err("The MCP command is not a native Windows executable".into());}
    let sha:String=hasher.finalize().iter().map(|b|format!("{b:02x}")).collect();
    Ok(Some(Runtime{_parents:parents,_file:file,metadata:json!({"executable":id,"sha256":sha,"argsCount":entry["args"].as_array().map_or(0,Vec::len),"argsWitness":private_revision(&entry["args"])? ,"execution":"The executable is hash-verified at configuration time only. Future third-party MCP clients can execute this configured path with these literal arguments; those clients do not enforce this hash and may execute a later replacement. This action does not run it."})}))
}
fn incoming(tool:&Tool,selected:&[String])->Result<Map<String,Value>,String> {
    let raw=super::target_entries(tool).map_err(|_|"Cannot inspect this client's user-scope MCP entries")?;
    let normalized=super::read_tool(tool).map_err(|_|"Cannot normalize this client's MCP entries")?;
    let mut result=Map::new();for name in selected {
        let entry=raw.get(name).ok_or("The selected server is not in this client's user scope; project-local import is not supported")?;
        match tool.shape {
            Shape::McpServers=>{},
            Shape::OpenCode=>{let object=entry.as_object().ok_or("Invalid OpenCode MCP entry")?;if object.keys().any(|k|!["type","command","environment","url","headers","enabled"].contains(&k.as_str()))
                || !matches!(entry["type"].as_str(),Some("local"|"remote"))
                || entry.get("enabled").is_some_and(|v|!v.is_boolean())
                || ["environment","headers"].iter().any(|key|entry.get(*key).is_some_and(|v|v.as_object().is_none_or(|o|!o.is_empty())))
                || (entry["type"]=="local" && (entry.get("url").is_some()||entry["command"].as_array().is_none_or(|a|a.is_empty()||a.iter().any(|v|!v.is_string()))))
                || (entry["type"]=="remote" && (entry.get("command").is_some()||!entry["url"].is_string()))
                {return Err("The selected OpenCode entry has unsupported, malformed or credential-bearing settings; it was not imported".into());}},
            Shape::CodexToml=>{let doc:toml_edit::DocumentMut=entry.as_str().ok_or("Invalid Codex MCP entry")?.parse().map_err(|_|"Cannot inspect Codex MCP table")?;if doc.iter().any(|(k,_)|!["command","args","env","url","http_headers","enabled"].contains(&k))
                || ["command","url"].iter().any(|key|doc.get(key).is_some_and(|v|v.as_str().is_none()))
                || doc.get("enabled").is_some_and(|v|v.as_bool().is_none())
                || doc.get("args").is_some_and(|v|v.as_array().is_none_or(|a|a.iter().any(|v|v.as_str().is_none())))
                || ["env","http_headers"].iter().any(|key|doc.get(key).is_some_and(|v|v.as_table_like().is_none_or(|t|!t.is_empty())))
                {return Err("The selected Codex entry has unsupported, malformed or credential-bearing settings; it was not imported".into());}},
        }
        let mut entry=normalized.get(name).cloned().ok_or("The selected MCP entry cannot be normalized")?;validate_entry(name,&entry)?;entry.as_object_mut().unwrap().insert("enabled".into(),json!(false));result.insert(name.clone(),entry);
    }Ok(result)
}
fn target_text(tool:&Tool,current:&str,payload:&[(String,Value)])->Result<(String,Map<String,Value>),String> {
    if tool.shape==Shape::CodexToml {let(text,_,entries)=super::render_codex(current,payload)?;if text.len()>LIMIT{return Err("Resulting Codex configuration exceeds 1 MiB".into());}return Ok((text,entries));}
    let mut doc=document(current)?;let key=if tool.shape==Shape::OpenCode{"mcp"}else{"mcpServers"};let mut map=servers(&doc,key)?;
    for(name,entry)in payload{let mut entry=if tool.shape==Shape::OpenCode{super::canonical_to_opencode(entry)}else{entry.clone()};if tool.shape!=Shape::OpenCode{entry.as_object_mut().unwrap().remove("enabled");}map.insert(name.clone(),entry);}
    doc.insert(key.into(),json!(map));Ok((encode(&doc)?,map))
}
struct Capture { files:Vec<Snapshot>, replacements:Vec<(usize,String)>, _runtimes:Vec<Runtime>, account:String, plan:Value }
fn capture_at(name:&str,input:&Value,source_path:&Path,tool:Option<Tool>,account:&str,root:&str,write:bool)->Result<Capture,String> {
    input_valid(name,input)?;let action=operation(name).unwrap();let source=snapshot(source_path,write&&action!="sync")?;
    let mut doc=if source.file.is_some(){document(&source.text)?}else{document(super::SOURCE_TEMPLATE)?};let mut current=servers(&doc,"mcpServers")?;
    let mut files=vec![source];let mut replacements=vec![];let mut runtimes=vec![];let mut selected=vec![];let mut effects=vec![];let mut reviewed_transports=vec![];
    match action {
        "create"=>{if files[0].file.is_some(){return Err("The canonical MCP source already exists".into());}replacements.push((0,super::SOURCE_TEMPLATE.to_owned()));},
        "add"=>{
            let selected_name=field(input,"name")?;if current.contains_key(selected_name){return Err("MCP add is create-only; this name already exists".into());}
            let transport=field(input,"transport")?;let args=input["args"].as_array().ok_or("MCP args must be an array")?;
            let entry=match transport {"http" if field(input,"command")?.is_empty()&&args.is_empty()=>json!({"type":"http","url":field(input,"url")?,"enabled":false}),"stdio" if field(input,"url")?.is_empty()=>json!({"command":field(input,"command")?,"args":args,"enabled":false}),_=>return Err("Choose either one HTTP URL or a stdio command/args; unused fields must be empty".into())};
            validate_entry(selected_name,&entry)?;if let Some(runtime)=runtime(&entry)?{runtimes.push(runtime);}reviewed_transports.push(json!({"name":selected_name,"transport":entry}));effects.push(json!({"name":selected_name,"enabled":false,"entryWitness":private_revision(&entry)?}));current.insert(selected_name.into(),entry);selected.push(selected_name.to_owned());
        },
        "toggle"|"remove"=>{let selected_name=field(input,"name")?;let entry=current.get_mut(selected_name).ok_or("The selected server is not in the canonical source")?;validate_entry(selected_name,entry)?;reviewed_transports.push(json!({"name":selected_name,"transport":entry.clone()}));
            if action=="toggle"{let enabled=input["enabled"].as_bool().ok_or("MCP enabled must be a boolean")?;if enabled{if let Some(runtime)=runtime(entry)?{runtimes.push(runtime);}}entry.as_object_mut().unwrap().insert("enabled".into(),json!(enabled));effects.push(json!({"name":selected_name,"enabled":enabled,"entryWitness":private_revision(entry)?}));}else{current.remove(selected_name);effects.push(json!({"name":selected_name,"removedFromSource":true,"existingClientPlacementsRemoved":false}));}selected.push(selected_name.to_owned());},
        "import"|"sync"=>{
            selected=names(input)?;let tool=tool.ok_or("Choose a known MCP client")?;
            if input["client"]!=tool.id{return Err("MCP client identity changed".into());}
            if tool.path==source_path{return Err("The client runtime path aliases the canonical source".into());}
            files.push(snapshot(&tool.path,write&&action=="sync")?);
            if action=="import"{if files[1].file.is_none(){return Err("The selected MCP client has no configuration to import".into());}for(name,entry)in incoming(&tool,&selected)?{if current.contains_key(&name){return Err("An imported name already exists in the source; no entries were replaced".into());}if let Some(runtime)=runtime(&entry)?{runtimes.push(runtime);}reviewed_transports.push(json!({"name":name,"transport":entry}));effects.push(json!({"name":name,"enabled":false,"entryWitness":private_revision(&entry)?}));current.insert(name,entry);}}
            else{
                let receipt=super::receipt_path(&tool);if receipt==*source_path{return Err("MCP receipt aliases the canonical source".into());}files.push(snapshot(&receipt,write)?);
                let mut receipts=document(&files[2].text)?;let before=super::target_entries(&tool).map_err(|_|"Cannot inspect the selected MCP target")?;let mut payload=vec![];
                for name in &selected {let entry=current.get(name).ok_or("A selected MCP server is missing from the source")?;validate_entry(name,entry)?;if entry.get("enabled").and_then(Value::as_bool)==Some(false){return Err("A selected MCP server is disabled; review and enable it before syncing".into());}if let Some(existing)=before.get(name){if !super::receipt_matches(&receipts,name,existing){return Err("The target entry is unowned or changed; existing client configuration was preserved".into());}incoming(&tool,&[name.clone()])?;}if let Some(runtime)=runtime(entry)?{runtimes.push(runtime);}reviewed_transports.push(json!({"name":name,"transport":entry}));effects.push(json!({"name":name,"entryWitness":private_revision(entry)?,"persistentClient":tool.id}));payload.push((name.clone(),entry.clone()));}
                let(text,committed)=target_text(&tool,&files[1].text,&payload)?;for name in &selected{receipts.insert(name.clone(),json!(super::entry_digest(committed.get(name).ok_or("MCP serialization dropped a selected entry")?)));}replacements.push((1,text));replacements.push((2,encode(&receipts)?));
            }
        },_=>unreachable!(),
    }
    if action!="create"&&action!="sync"{if current.len()>100{return Err("Resulting canonical MCP source exceeds 100 entries".into());}doc.insert("mcpServers".into(),json!(current));replacements.push((0,encode(&doc)?));}
    let changes:Vec<_>=replacements.iter().map(|(index,text)|Ok::<Value,String>(json!({"path":files[*index].path,"before":files[*index].metadata,"afterWitness":private_witness(text.as_bytes())?,"afterBytes":text.len()}))).collect::<Result<_,_>>()?;
    let metadata:Vec<_>=files.iter().map(|f|f.metadata.clone()).collect();let runtime_metadata:Vec<_>=runtimes.iter().map(|r|r.metadata.clone()).collect();
    let mut plan=json!({"action":action,"accountBinding":account,"grantRoot":root,"client":input.get("client"),"names":selected,"files":metadata,"changes":changes,"servers":effects,"runtimes":runtime_metadata,"persistent":true,"credentialsResolved":false,"network":false,"processesStarted":false,"scope":"This OS user's fixed MCP configuration files; changes survive automation revocation and apply to future client sessions in any project. Source add/import remain disabled. Enable makes the entry eligible for later sync. Only sync changes the selected client's runtime configuration. Existing active clients are not restarted.","recovery":"Each replaced exact original file is retained under a new sibling .spale-mcp-recovery-* name. A sync writes its configuration and ownership receipt separately; partial results name every completed file. No unrelated entries are removed."});
    plan["reviewedTransports"]=json!(reviewed_transports);
    plan["revision"]=json!(private_revision(&plan)?);if !name.ends_with("_plan")&&input["expectedRevision"]!=plan["revision"]{return Err("The MCP source, target, installed executable, account or profile identity changed; request a fresh action plan".into());}
    Ok(Capture{files,replacements,_runtimes:runtimes,account:account.to_owned(),plan})
}
fn capture(name:&str,input:&Value,root:&str,write:bool)->Result<Capture,String> {
    let tool=if matches!(operation(name),Some("import"|"sync")){let tool=super::tool_by_id(field(input,"client")?).ok_or("Unknown MCP client")?;if !super::tool_present(&tool){return Err("The selected MCP client is not installed".into());}Some(tool)}else{None};
    capture_at(name,input,&super::canonical_path(),tool,&account()?,root,write)
}
pub fn preflight(name:&str,input:&Value,root:&str)->Result<Value,String> {let _lock=super::CONFIG_WRITE_LOCK.lock().map_err(|_|"MCP configuration is busy")?;Ok(capture(name,input,root,false)?.plan)}
fn public_plan(mut plan:Value)->Value {plan.as_object_mut().unwrap().remove("reviewedTransports");plan}
fn apply(captured:Capture,review:&Value,authorized:impl Fn()->Result<(),String>)->Result<Value,String> {
    if captured.plan!=*review{return Err("MCP configuration changed after native review".into());}
    let mut stages=Vec::new();for(index,text)in &captured.replacements{let parent=captured.files[*index].path.parent().unwrap();match crate::addons_hooks::automation::create_stage_preserving_acl(&parent.join(format!(".spale-mcp-stage-{}",crate::core::new_uuid())),text,captured.files[*index].file.as_ref()){Ok(file)=>stages.push((*index,file)),Err(_)=>{for(_,stage)in &stages{let _=crate::automation_skills_local::discard_held(stage);}return Err("Could not stage MCP changes with the original file permissions; original files were preserved".into());}}}
    let mut completed=vec![];let result=(||{authorized()?;for(index,stage)in &stages{
        authorized()?;let source=&captured.files[*index];let target=source.path.file_name().unwrap();let recovery=source.path.parent().unwrap().join(format!(".spale-mcp-recovery-{}",crate::core::new_uuid()));
        if let Some(file)=source.file.as_ref(){crate::automation_skills_local::rename_held(file,recovery.file_name().unwrap()).map_err(|_|"The exact original MCP file could not be retained")?;}
        if crate::automation_skills_local::rename_held(stage,target).is_err(){if let Some(file)=source.file.as_ref(){if crate::automation_skills_local::rename_held(file,target).is_err(){return Err(format!("A concurrent MCP target was preserved; the original remains at {}",recovery.display()));}}return Err("The MCP target changed; its original was restored when possible".into());}
        completed.push(json!({"path":source.path,"witness":captured.plan["changes"].as_array().unwrap().iter().find(|v|v["path"]==json!(source.path)).map(|v|v["afterWitness"].clone()),"recoveryPath":source.file.as_ref().map(|_|recovery)}));
    }Ok(())})();
    if let Err(error)=result {for(index,stage)in &stages{if !completed.iter().any(|v|v["path"]==json!(captured.files[*index].path)){let _=crate::automation_skills_local::discard_held(stage);}}if completed.is_empty(){return Err(error);}return Ok(json!({"ok":false,"partial":true,"error":error,"completed":completed,"processesStarted":false,"network":false}));}
    Ok(json!({"ok":true,"action":captured.plan["action"],"client":captured.plan["client"],"names":captured.plan["names"],"changed":completed,"persistent":true,"configurationChanged":true,"processesStarted":false,"network":false}))
}
pub fn execute(name:&str,input:&Value,root:&str,review:&Value)->Result<Value,String> {
    let _lock=super::CONFIG_WRITE_LOCK.lock().map_err(|_|"MCP configuration is busy")?;
    let captured=capture(name,input,root,!name.ends_with("_plan"))?;if name.ends_with("_plan"){return Ok(public_plan(captured.plan));}
    let expected=captured.account.clone();apply(captured,review,||if account()?==expected{Ok(())}else{Err("The verified account changed before MCP publication".into())})
}

#[cfg(test)]
mod tests {
    use super::*;
    struct Fixture {root:PathBuf,source:PathBuf,target:PathBuf}
    impl Fixture {
        fn new()->Self {let root=std::env::temp_dir().join(format!("spale-mcp-fixture-{}",crate::core::new_uuid()));std::fs::create_dir(&root).unwrap();Self{source:root.join("source.json"),target:root.join("client.json"),root}}
        fn tool(&self,shape:Shape)->Tool {Tool{id:"codex",display:"Fixture only",shape,path:self.target.clone()}}
        fn capture(&self,name:&str,input:&Value,tool:Option<Tool>,write:bool)->Result<Capture,String>{capture_at(name,input,&self.source,tool,"fixture-account","D:/fixture-project",write)}
        fn source(&self,value:Value){std::fs::write(&self.source,serde_json::to_string(&value).unwrap()).unwrap();}
    }
    impl Drop for Fixture {fn drop(&mut self){let _=std::fs::remove_dir_all(&self.root);}}
    fn http()->Value {json!({"type":"http","url":"https://fixture.invalid/mcp","enabled":true})}
    fn apply_from(f:&Fixture,base:&str,mut input:Value,tool:Option<Tool>)->Value {
        let plan=f.capture(&format!("{base}_plan"),&input,tool,false).unwrap().plan;input["expectedRevision"]=plan["revision"].clone();
        let tool=if base=="mcp_sync"||base=="mcp_source_import"{Some(f.tool(Shape::McpServers))}else{None};
        let captured=f.capture(base,&input,tool,true).unwrap();apply(captured,&plan,||Ok(())).unwrap()
    }
    #[test]fn mcp_create_add_toggle_remove_are_disabled_recoverable_and_finite(){
        let f=Fixture::new();assert_eq!(apply_from(&f,"mcp_source_create",json!({}),None)["ok"],true);
        assert!(f.capture("mcp_source_create_plan",&json!({}),None,false).is_err());
        let input=json!({"name":"fixture","transport":"http","command":"","args":[],"url":"https://fixture.invalid/mcp"});
        let result=apply_from(&f,"mcp_source_add",input.clone(),None);assert!(result["changed"][0]["recoveryPath"].as_str().is_some());
        let doc=document(&std::fs::read_to_string(&f.source).unwrap()).unwrap();assert_eq!(doc["mcpServers"]["fixture"]["enabled"],false);
        assert!(f.capture("mcp_source_add_plan",&input,None,false).is_err());
        apply_from(&f,"mcp_source_toggle",json!({"name":"fixture","enabled":true}),None);
        let plan=f.capture("mcp_source_remove_plan",&json!({"name":"fixture"}),None,false).unwrap().plan;
        assert_eq!(plan["reviewedTransports"][0]["transport"]["url"],"https://fixture.invalid/mcp");
        assert!(!public_plan(plan).to_string().contains("https://fixture.invalid"));
        apply_from(&f,"mcp_source_remove",json!({"name":"fixture"}),None);
        assert!(document(&std::fs::read_to_string(&f.source).unwrap()).unwrap()["mcpServers"].as_object().unwrap().is_empty());
    }
    #[test]fn mcp_preserves_unrelated_secrets_and_refuses_selected_credentials(){
        let f=Fixture::new();f.source(json!({"privateSetting":"fixture-unrelated-value","mcpServers":{"fixture":http(),"credentialled":{"url":"https://fixture.invalid","headers":{"Authorization":"fixture-existing-value"}}}}));
        let plan=f.capture("mcp_source_toggle_plan",&json!({"name":"fixture","enabled":false}),None,false).unwrap().plan;
        let raw=std::fs::read(&f.source).unwrap();assert_ne!(plan["files"][0]["witness"],hash(&raw));assert!(!public_plan(plan.clone()).to_string().contains(&hash(&raw)));
        assert!(!plan.to_string().contains("fixture-unrelated-value"));assert!(!plan.to_string().contains("fixture-existing-value"));
        apply_from(&f,"mcp_source_toggle",json!({"name":"fixture","enabled":false}),None);
        let text=std::fs::read_to_string(&f.source).unwrap();assert!(text.contains("fixture-unrelated-value"));assert!(text.contains("fixture-existing-value"));
        assert!(f.capture("mcp_source_toggle_plan",&json!({"name":"credentialled","enabled":true}),None,false).is_err());
        assert!(f.capture("mcp_source_remove_plan",&json!({"name":"fixture","unexpected":true}),None,false).is_err());
        assert!(validate_entry("x",&json!({"type":"http","url":"https://fixture.invalid?token=x"})).is_err());
    }
    #[test]fn mcp_sync_is_one_client_owned_and_preserves_unrelated_configuration(){
        let f=Fixture::new();f.source(json!({"mcpServers":{"fixture":http()}}));
        std::fs::write(&f.target,"{\"privateSetting\":\"fixture-value\",\"mcpServers\":{\"unrelated\":{\"url\":\"https://unrelated.invalid\"}}}").unwrap();
        let input=json!({"client":"codex","names":["fixture"]});let result=apply_from(&f,"mcp_sync",input.clone(),Some(f.tool(Shape::McpServers)));
        assert_eq!(result["changed"].as_array().unwrap().len(),2);assert_eq!(result["processesStarted"],false);
        let doc=document(&std::fs::read_to_string(&f.target).unwrap()).unwrap();assert_eq!(doc["privateSetting"],"fixture-value");assert!(doc["mcpServers"]["unrelated"].is_object());assert!(doc["mcpServers"]["fixture"].get("enabled").is_none());
        assert!(f.capture("mcp_sync_plan",&input,Some(f.tool(Shape::McpServers)),false).is_ok());
        let mut modified=doc;modified["mcpServers"]["fixture"]["url"]=json!("https://user-edited.invalid");std::fs::write(&f.target,encode(&modified).unwrap()).unwrap();
        assert!(f.capture("mcp_sync_plan",&input,Some(f.tool(Shape::McpServers)),false).is_err());
    }
    #[test]fn mcp_import_is_selected_disabled_and_does_not_widen_project_scope(){
        let f=Fixture::new();f.source(json!({"mcpServers":{}}));std::fs::write(&f.target,serde_json::to_string(&json!({"mcpServers":{"fixture":http(),"other":http()},"projects":{"D:/elsewhere":{"mcpServers":{"project-only":http()}}}})).unwrap()).unwrap();
        let result=apply_from(&f,"mcp_source_import",json!({"client":"codex","names":["fixture"]}),Some(f.tool(Shape::McpServers)));assert_eq!(result["ok"],true);
        let doc=document(&std::fs::read_to_string(&f.source).unwrap()).unwrap();assert_eq!(doc["mcpServers"]["fixture"]["enabled"],false);assert!(doc["mcpServers"].get("other").is_none());
        assert!(f.capture("mcp_source_import_plan",&json!({"client":"codex","names":["project-only"]}),Some(f.tool(Shape::McpServers)),false).is_err());
    }
    #[test]fn mcp_native_runtime_hash_is_held_and_shells_are_refused(){
        let f=Fixture::new();let exe=f.root.join("fixture-native.exe");std::fs::write(&exe,b"MZ fixture non-executed bytes").unwrap();
        let entry=json!({"command":exe,"args":["--serve"]});let checked=runtime(&entry).unwrap().unwrap();assert_eq!(checked.metadata["sha256"],hash(b"MZ fixture non-executed bytes"));
        assert!(std::fs::write(&exe,b"changed").is_err());drop(checked);
        assert!(runtime(&json!({"command":f.root.join("node.exe"),"args":["server.js"]})).is_err());
        assert!(validate_entry("x",&json!({"command":exe,"args":["--eval","evil"]})).is_err());
        let link=f.root.join("linked.exe");std::fs::hard_link(&exe,&link).unwrap();assert!(runtime(&entry).is_err());
    }
    #[test]fn mcp_stale_revision_revocation_and_racing_new_target_do_not_overwrite(){
        let f=Fixture::new();let plan=f.capture("mcp_source_create_plan",&json!({}),None,false).unwrap().plan;
        let input=json!({"expectedRevision":plan["revision"]});let captured=f.capture("mcp_source_create",&input,None,true).unwrap();
        assert!(apply(captured,&plan,||Err("fixture revoked".into())).is_err());assert!(!f.source.exists());
        let captured=f.capture("mcp_source_create",&input,None,true).unwrap();std::fs::write(&f.source,"concurrent user file").unwrap();
        assert!(apply(captured,&plan,||Ok(())).is_err());assert_eq!(std::fs::read_to_string(&f.source).unwrap(),"concurrent user file");
        assert!(f.capture("mcp_source_create",&input,None,true).is_err());
    }
    #[test]fn mcp_sync_partial_failure_names_completed_files_and_keeps_receipt_original(){
        use std::cell::Cell;let f=Fixture::new();f.source(json!({"mcpServers":{"fixture":http()}}));
        let mut input=json!({"client":"codex","names":["fixture"]});let plan=f.capture("mcp_sync_plan",&input,Some(f.tool(Shape::McpServers)),false).unwrap().plan;input["expectedRevision"]=plan["revision"].clone();
        let captured=f.capture("mcp_sync",&input,Some(f.tool(Shape::McpServers)),true).unwrap();let calls=Cell::new(0);
        let result=apply(captured,&plan,||{calls.set(calls.get()+1);if calls.get()==3{Err("fixture authority revoked between files".into())}else{Ok(())}}).unwrap();
        assert_eq!(result["partial"],true);assert_eq!(result["completed"].as_array().unwrap().len(),1);assert!(f.target.exists());assert!(!super::super::receipt_path(&f.tool(Shape::McpServers)).exists());
        assert!(f.capture("mcp_sync_plan",&json!({"client":"codex","names":["fixture"]}),Some(f.tool(Shape::McpServers)),false).is_err());
    }
    #[test]fn mcp_codecs_share_ui_serialization_and_reject_unknown_import_settings(){
        let f=Fixture::new();f.source(json!({"mcpServers":{}}));std::fs::write(&f.target,"# fixture comment\nmodel = \"fixture\"\n[mcp_servers.fixture]\nurl = \"https://fixture.invalid/mcp\"\n").unwrap();
        let input=json!({"client":"codex","names":["fixture"]});assert!(f.capture("mcp_source_import_plan",&input,Some(f.tool(Shape::CodexToml)),false).is_ok());
        std::fs::write(&f.target,"[mcp_servers.fixture]\nurl = \"https://fixture.invalid/mcp\"\noauth_token = \"fixture-existing-value\"\n").unwrap();assert!(f.capture("mcp_source_import_plan",&input,Some(f.tool(Shape::CodexToml)),false).is_err());
        let(text,_,entries)=super::super::render_codex("# preserve\nmodel = \"fixture\"\n",&[("fixture".into(),http())]).unwrap();assert!(text.contains("# preserve"));assert!(entries.contains_key("fixture"));
        let(text,_)=target_text(&f.tool(Shape::OpenCode),"{\"theme\":\"fixture\"}",&[("fixture".into(),http())]).unwrap();let value:Value=serde_json::from_str(&text).unwrap();assert_eq!(value["theme"],"fixture");assert_eq!(value["mcp"]["fixture"]["type"],"remote");
    }
}
