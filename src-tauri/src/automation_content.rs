use serde_json::{json,Value};
use sha2::{Digest,Sha256};
use std::path::Path;
#[path="automation_memory_setup.rs"]
mod memory_setup;

fn no_links(path:&Path)->bool {
    path.ancestors().all(|p|std::fs::symlink_metadata(p).is_ok_and(|m|{
        #[cfg(windows)] {use std::os::windows::fs::MetadataExt;!m.file_type().is_symlink()&&m.file_attributes()&0x400==0}
        #[cfg(not(windows))] {!m.file_type().is_symlink()}
    }))
}
fn lock_parents(path:&Path)->Result<Vec<std::fs::File>,String> {
    if !no_links(path){return Err("Linked or missing content folders are not supported.".into());}
    crate::automation_browser::lock_directory(path)
}
pub fn export_note(path:&str,format:&str,content:&str)->Result<Value,String> {
    if !crate::core::folder_open_to_run(path){return Err("Notes cannot be exported into SpaleStudio's own data folder.".into());}
    export_note_at(Path::new(path),format,content)
}
fn export_note_at(path:&Path,format:&str,content:&str)->Result<Value,String> {
    use std::io::Write;
    let extension=match format {"markdown"=>"md","html"=>"html",_=>return Err("Unsupported note export format.".into())};
    if path.extension().and_then(|s|s.to_str())!=Some(extension)||content.len()>512*1024 {
        return Err("Use a new .md or .html file matching the format, with at most 512 KiB.".into());
    }
    let parent=path.parent().filter(|p|p.is_dir()).ok_or("Export parent folder must already exist.")?;
    let _parents=lock_parents(parent)?;
    let result=(||->std::io::Result<()>{
        let mut file=crate::automation_browser::create_new_file(path)?;
        file.write_all(content.as_bytes())?;file.sync_all()
    })();
    result.map_err(|_|"Export could not finish. Existing files were kept; inspect the named new export for partial data before retrying.".to_string())?;
    Ok(json!({"exported":true,"path":path.to_string_lossy(),"bytes":content.len()}))
}
fn bytes_digest(bytes:&[u8])->String {Sha256::digest(bytes).iter().map(|b|format!("{b:02x}")).collect()}
fn digest(value:&Value)->String {bytes_digest(&serde_json::to_vec(value).unwrap())}

pub fn handles(name:&str)->bool {memory_setup::handles(name)||matches!(name,"memory_hub_sources"|"memory_hub_discover"|"memory_hub_register"|"skill_source_list"|"skill_source_read"|"skill_source_adopt")}
fn field<'a>(input:&'a Value,key:&str)->Result<&'a str,String>{input[key].as_str().filter(|s|!s.is_empty()).ok_or_else(||format!("Missing selected source {key}."))}
fn identity(path:&Path)->Result<Value,String>{
    if !no_links(path){return Err("Linked or missing sources are not supported.".into());}
    let metadata=std::fs::symlink_metadata(path).map_err(|_|"Cannot inspect the selected source.")?;
    let time=|value:std::io::Result<std::time::SystemTime>|value.ok().and_then(|v|v.duration_since(std::time::UNIX_EPOCH).ok()).map(|v|v.as_nanos().to_string());
    let mut value=json!({"path":path.to_string_lossy(),"created":time(metadata.created()),"directory":metadata.is_dir()});
    if metadata.is_file(){value["bytes"]=json!(metadata.len());value["modified"]=json!(time(metadata.modified()));}
    #[cfg(windows)]{
        use std::os::windows::{fs::OpenOptionsExt,io::AsRawHandle};
        use windows::Win32::{Foundation::HANDLE,Storage::FileSystem::{GetFileInformationByHandle,BY_HANDLE_FILE_INFORMATION}};
        let file=std::fs::OpenOptions::new().read(true).share_mode(3).custom_flags(0x02000000|0x00200000).open(path).map_err(|_|"The selected source is busy.")?;
        let mut info=BY_HANDLE_FILE_INFORMATION::default();
        unsafe{GetFileInformationByHandle(HANDLE(file.as_raw_handle()),&mut info)}.map_err(|_|"Cannot identify the selected source.")?;
        if metadata.is_file()&&info.nNumberOfLinks!=1{return Err("Hard-linked sources are not supported.".into());}
        value["fileIdentity"]=json!([info.dwVolumeSerialNumber,info.nFileIndexHigh,info.nFileIndexLow]);
    }
    Ok(value)
}
fn source_id(kind:&str,path:&str)->String{digest(&json!([kind,path.replace('\\',"/").trim_end_matches('/').to_lowercase()]))}
// Where hubs are looked for: the project folder this client was approved for, then every saved hub path.
fn hub_sources(root:&str)->Value{
    let mut rows=Vec::new();
    let registered=crate::memvault::hub_list();
    let paths=std::iter::once(root.to_owned()).filter(|r|!r.is_empty()).chain(registered.iter().cloned());
    for path in paths.take(512){
        if !crate::core::folder_open_to_run(&path)||crate::core::is_drive_root_or_home(&path){continue;}
        let id=source_id("memory",&path);
        if rows.iter().any(|r:&Value|r["sourceId"]==id){continue;}
        rows.push(json!({"sourceId":id,"path":path,"registered":registered.iter().any(|h|source_id("memory",h)==id)}));
    }
    json!({"sources":rows,"scope":"the approved project folder and saved hub paths; metadata only","contentAccessExpanded":false})
}
fn hub_source(input:&Value,root:&str)->Result<Value,String>{
    let list=hub_sources(root);list["sources"].as_array().unwrap().iter().find(|r|r["sourceId"].as_str()==Some(field(input,"sourceId").unwrap_or(""))).cloned().ok_or("Select a current sourceId from memory_hub_sources.".into())
}
fn relative_hub(source:&Path,relative:&str)->Result<std::path::PathBuf,String>{
    if relative=="."{return Ok(source.to_path_buf());}
    if relative.is_empty()||relative.len()>512||relative.contains(['\\',':','\0'])||relative.split('/').any(|s|s.is_empty()||s=="."||s==".."||s.ends_with(['.',' '])||s.chars().any(char::is_control)){
        return Err("Choose the exact relativePath returned by memory_hub_discover.".into());
    }
    Ok(source.join(relative))
}
fn existing_hub_identity(path:&Path)->Result<Value,String>{
    let hub=path.join(crate::memvault::HUB_DIR);
    if !crate::memvault::modern_hub_ready(path){return Err("Only a complete existing .spalememory hub can be registered; initialize or recover it in Memory first.".into());}
    Ok(json!({"folder":identity(path)?,"hub":identity(&hub)?}))
}
fn discover_at(source:&Path,source_id:&str,depth:usize,limit:usize)->Result<Value,String>{
    let _parents=lock_parents(source)?;
    let mut queue=std::collections::VecDeque::from([(source.to_path_buf(),0usize)]);
    let mut rows=Vec::new();let mut visited=0usize;let mut truncated=false;let started=std::time::Instant::now();
    while let Some((directory,level))=queue.pop_front(){
        if visited>=2000||rows.len()>=limit||started.elapsed()>std::time::Duration::from_secs(3){truncated=true;break;}
        let Ok(_guard)=lock_parents(&directory) else {continue};
        if let Ok(state)=existing_hub_identity(&directory){
            let relative=directory.strip_prefix(source).map_err(|_|"Discovery left its selected folder.")?;
            rows.push(json!({"sourceId":source_id,"relativePath":if relative.as_os_str().is_empty(){".".to_owned()}else{relative.to_string_lossy().replace('\\',"/")},"path":directory.to_string_lossy(),"revision":digest(&state)}));
        }
        if level>=depth{continue;}
        let Ok(entries)=std::fs::read_dir(&directory) else {continue};
        let mut children=Vec::new();
        for entry in entries.flatten(){
            visited+=1;if visited>=2000||started.elapsed()>std::time::Duration::from_secs(3){truncated=true;break;}
            let name=entry.file_name().to_string_lossy().to_string();
            if name.starts_with('.')||["node_modules","target","AppData","Windows","Program Files","Program Files (x86)","ProgramData","dist","build","venv","__pycache__","vendor","OneDrive","System Volume Information"].iter().any(|s|name.eq_ignore_ascii_case(s)){continue;}
            if entry.file_type().is_ok_and(|t|t.is_dir()&&!t.is_symlink())&&no_links(&entry.path()){children.push(entry.path());}
        }
        children.sort();queue.extend(children.into_iter().map(|p|(p,level+1)));
    }
    Ok(json!({"hubs":rows,"truncated":truncated,"visitedEntries":visited,"contentRead":false,"folderTrustChanged":false}))
}
fn skill_namespace(input:&Value)->Result<(&'static str,&'static str,&'static str,&'static str),String>{
    match input.get("source").map(Value::as_str).unwrap_or(Some("user_claude")) {
        Some("user_claude")=>Ok(("user_claude","user","claude",".claude/skills")),
        Some("user_codex")=>Ok(("user_codex","user","codex",".codex/skills")),
        Some("user_agents")=>Ok(("user_agents","user","agents",".agents/skills")),
        Some("project_claude")=>Ok(("project_claude","project","claude",".claude/skills")),
        Some("project_agents")=>Ok(("project_agents","project","agents",".agents/skills")),
        _=>Err("Choose a supported fixed installed skill source.".into())
    }
}
pub(crate) fn skill_root(input:&Value,project:&str)->Result<std::path::PathBuf,String>{
    let (_,scope,_,suffix)=skill_namespace(input)?;
    let base=if scope=="project"{project.to_owned()}else{std::env::var("USERPROFILE").map_err(|_|"The user skill folder is unavailable.")?};
    if base.is_empty()||!Path::new(&base).is_absolute(){return Err("The selected skill root is unavailable.".into());}
    Ok(Path::new(&base).join(suffix))
}
fn skill_sources_at(root:&Path,input:&Value)->Result<Value,String>{
    let (kind,scope,program,_)=skill_namespace(input)?;
    if !root.try_exists().map_err(|_|"Cannot inspect the installed skill folder.")?{return Ok(json!({"sources":[],"truncated":false}));}
    let _parents=lock_parents(root)?;
    let mut rows=Vec::new();let mut scanned=0;let mut truncated=false;
    for entry in std::fs::read_dir(root).map_err(|_|"Cannot list installed skill sources.")?.flatten(){
        scanned+=1;if scanned>2000||rows.len()>=200{truncated=true;break;}
        let name=entry.file_name().to_string_lossy().to_string();if !crate::skillsfs::read_name_ok(&name){continue;}
        let path=entry.path().join("SKILL.md");if !path.is_file(){continue;}
        let Ok(state)=identity(&path) else {continue};
        if state["bytes"].as_u64().unwrap_or(u64::MAX)>128*1024{continue;}
        rows.push(json!({"sourceId":source_id(&format!("{scope}/{program}"),&path.to_string_lossy()),"sourceRevision":digest(&state),"sourceKind":kind,"scope":scope,"program":program,"name":name,"path":path.to_string_lossy(),"bytes":state["bytes"]}));
    }
    rows.sort_by(|a,b|a["name"].as_str().cmp(&b["name"].as_str()));
    Ok(json!({"sources":rows,"truncated":truncated,"sourceKind":kind,"scope":scope,"metadataOnly":true}))
}
pub(crate) fn selected_source_at(root:&Path,input:&Value)->Result<Value,String>{
    let list=skill_sources_at(root,input)?;
    let row=list["sources"].as_array().unwrap().iter().find(|r|r["sourceId"].as_str()==Some(field(input,"sourceId").unwrap_or(""))).cloned().ok_or("Select a current sourceId from skill_source_list.")?;
    if row["sourceRevision"].as_str()!=Some(field(input,"expectedSourceRevision")?){return Err("The installed source changed; list skill sources again.".into());}
    Ok(row)
}
fn read_source(row:&Value)->Result<Value,String>{
    let result=crate::skillsfs::read_selected_source(Path::new(field(row,"path")?));
    if result["success"]!=true{return Err(result["error"].as_str().unwrap_or("The selected source could not be read.").to_owned());}
    if result["content"].as_str().is_none_or(|s|s.len()>128*1024){return Err("Selected source exceeds the 128 KiB automation limit.".into());}
    Ok(result)
}
pub fn preflight(name:&str,input:&Value,root:&str)->Result<Value,String>{
    if memory_setup::handles(name){return memory_setup::preflight(name,input,root);}
    match name {
        "memory_hub_sources"=>Ok(json!({"metadataOnly":true})),
        "skill_source_list"=>Ok(json!({"metadataOnly":true,"sourceKind":skill_namespace(input)?.0,"path":skill_root(input,root)?.to_string_lossy()})),
        "memory_hub_discover"|"memory_hub_register"=>{
            let source=hub_source(input,root)?;let path=Path::new(field(&source,"path")?);let _guard=lock_parents(path)?;
            let mut review=json!({"source":source,"sourceIdentity":identity(path)?,"folderTrustChanged":false,"contentAccessExpanded":false,"oneShot":true});
            if name=="memory_hub_discover"{
                let depth=input["maxDepth"].as_u64().filter(|n|*n<=4).ok_or("Discovery depth must be 0 through 4.")?;
                let limit=input["limit"].as_u64().filter(|n|(1..=100).contains(n)).ok_or("Discovery limit must be 1 through 100.")?;
                review["scan"]=json!({"maxDepth":depth,"limit":limit,"maxEntries":2000,"seconds":3,"noteContentRead":false});
            }else{
                let path=relative_hub(path,field(input,"relativePath")?)?;
                if !crate::core::folder_open_to_run(&path.to_string_lossy()){return Err("A hub cannot be in SpaleStudio's own data folder.".into());}
                let state=existing_hub_identity(&path)?;
                if input["expectedRevision"].as_str()!=Some(digest(&state).as_str()){return Err("The discovered hub changed; discover it again.".into());}
                review["selectedHub"]=json!({"path":path.to_string_lossy(),"identity":state,"registered":crate::memvault::hub_registered(&path.to_string_lossy())});
                review["changes"]=json!("Register this existing hub in Studio's saved hub list. Existing Memory views and background behavior can then include it. This action writes no hub files and does not expand this client's note or path permissions.");
            }
            Ok(review)
        },
        "skill_source_read"|"skill_source_adopt"=>{
            let row=selected_source_at(&skill_root(input,root)?,input)?;let source=read_source(&row)?;
            let mut review=json!({"source":row,"sha256":source["sha256"],"oneShot":true,"sourceModified":false,"contentAccessExpanded":false});
            if name=="skill_source_adopt"{
                let slug=field(input,"destinationSlug")?;if !crate::skillsfs::slug_ok(slug){return Err("Invalid private skill destination slug.".into());}
                review["destination"]=json!({"path":crate::skillsfs::skills_dir().join(format!("{slug}.spaleskills")).to_string_lossy(),"programs":[],"placementIntent":"omitted; Hub skips this source's provider placement","published":"draft","overwrite":false});
                review["changes"]=json!("Copy these reviewed instructions into a new private SpaleStudio skill. No source, CLI copy or published catalogue is changed.");
            }else{review["access"]=json!("Return this one installed skill's content, at most 128 KiB, to this approved client once.");}
            Ok(review)
        },
        _=>Err("Unsupported selected content source operation.".into())
    }
}
pub fn execute(name:&str,input:&Value,root:&str,review:&Value)->Result<Value,String>{
    if memory_setup::handles(name){return memory_setup::execute(name,input,root,review);}
    if preflight(name,input,root)?!=*review{return Err("The reviewed source changed; request fresh approval.".into());}
    match name{
        "memory_hub_sources"=>Ok(hub_sources(root)),
        "skill_source_list"=>skill_sources_at(&skill_root(input,root)?,input),
        "memory_hub_discover"=>discover_at(Path::new(field(&review["source"],"path")?),field(input,"sourceId")?,input["maxDepth"].as_u64().unwrap() as usize,input["limit"].as_u64().unwrap() as usize),
        "memory_hub_register"=>{
            let path=field(&review["selectedHub"],"path")?;
            let _guard=lock_parents(&Path::new(path).join(crate::memvault::HUB_DIR))?;
            if preflight(name,input,root)?!=*review{return Err("The reviewed hub changed; request fresh approval.".into());}
            crate::memvault::memory_hub_register_existing(path.to_owned())
        },
        "skill_source_read"|"skill_source_adopt"=>{
            let row=selected_source_at(&skill_root(input,root)?,input)?;let source=read_source(&row)?;
            if source["sha256"]!=review["sha256"]{return Err("The reviewed skill bytes changed; request fresh approval.".into());}
            Ok(json!({"source":source,"selected":row,"destinationSlug":input["destinationSlug"],"sourceModified":false}))
        },
        _=>Err("Unsupported selected content source operation.".into())
    }
}
fn layout_from_graph(hub:&str,graph:Value)->Value {
    let mut nodes:Vec<Value>=graph["nodes"].as_array().map(|rows|rows.iter().filter(|n|n["hub"].as_str()==Some(hub)).map(|n|json!({"id":n["id"],"x":n["x"],"y":n["y"]})).collect()).unwrap_or_default();
    nodes.sort_by(|a,b|a["id"].as_str().cmp(&b["id"].as_str()));
    let nodes=json!(nodes);json!({"hub":hub,"revision":digest(&nodes),"nodes":nodes})
}
fn checked_hub(hub:&str)->Result<String,String> {
    if !crate::core::folder_open_to_run(hub)||!crate::memvault::hub_registered(hub){return Err("Choose an existing registered Memory hub.".into());}
    let hub=crate::memvault::hub_list().into_iter().find(|registered|crate::core::real_resolve_public(registered)==crate::core::real_resolve_public(hub)).ok_or("Memory hub registration changed.")?;
    let directory=crate::memvault::hub_dir(&hub);
    if !no_links(&directory){return Err("Linked Memory hubs cannot be changed by automation.".into());}
    let layout=directory.join("_layout.json");
    if layout.try_exists().map_err(|_|"Cannot inspect Memory layout.")?&&!no_links(&layout){return Err("Linked Memory layouts are not supported.".into());}
    Ok(hub)
}
pub fn memory_layout_read(hub:&str)->Result<Value,String> {
    let hub=checked_hub(hub)?;Ok(layout_from_graph(&hub,crate::memvault::memory_graph()?))
}
fn positions(snapshot:&Value,items:&Value)->Result<Value,String> {
    let rows=items.as_array().filter(|r|r.len()<=2000).ok_or("Use at most 2000 graph positions.")?;
    let nodes=snapshot["nodes"].as_array().ok_or("Memory graph is unavailable.")?;
    let mut out=serde_json::Map::new();
    for row in rows {
        let id=row["id"].as_str().ok_or("Missing graph node id.")?;
        if !nodes.iter().any(|n|n["id"]==id)||out.contains_key(id){return Err("Graph positions must name each current hub node at most once.".into());}
        let coord=|key:&str|row[key].as_i64().filter(|n|(-100000..=100000).contains(n)).ok_or("Graph coordinates must be bounded integers.");
        out.insert(id.to_owned(),json!({"x":coord("x")?,"y":coord("y")?}));
    }
    Ok(Value::Object(out))
}
pub fn memory_layout_save(hub:&str,expected:&str,items:&Value)->Result<Value,String> {
    crate::memvault::publication_ready(hub)?;
    let hub=checked_hub(hub)?;
    let _hub=crate::memvault::lock_hub(&hub);
    let directory=crate::memvault::hub_dir(&hub);
    let _parents=lock_parents(&directory)?;
    let target=directory.join("_layout.json");
    if target.try_exists().map_err(|_|"Cannot inspect Memory layout.")?&&!no_links(&target){return Err("Linked Memory layouts cannot be changed.".into());}
    let snapshot=memory_layout_read(&hub)?;
    if snapshot["revision"].as_str()!=Some(expected){return Err("Memory graph changed. Read memory_layout_read again.".into());}
    let out=crate::memvault::memory_layout_save(hub.to_owned(),positions(&snapshot,items)?)?;
    if out["ok"]!=true{return Err(out["error"].as_str().unwrap_or("Memory layout was not saved.").to_owned());}
    memory_layout_read(&hub)
}

pub fn delete_skill_draft(slug:&str,expected:&str)->Result<Value,String> {
    if !crate::skillsfs::slug_ok(slug)||expected.len()!=64||!expected.bytes().all(|c|c.is_ascii_hexdigit()){
        return Err("Choose an exact skill slug and SHA-256 from skill_draft_read.".into());
    }
    let root=crate::skillsfs::skills_dir();
    let _parents=lock_parents(&root)?;
    delete_skill_draft_at(&root.join(format!("{slug}.spaleskills")),expected)
}
fn delete_skill_draft_at(path:&Path,expected:&str)->Result<Value,String> {
    use std::io::Read;
    if !no_links(path){return Err("Linked or missing skill sources cannot be removed.".into());}
    #[cfg(not(windows))] {let _=(path,expected);return Err("Safe skill source removal requires the Windows build.".into());}
    #[cfg(windows)] {
        use std::os::windows::fs::OpenOptionsExt;
        use std::os::windows::io::AsRawHandle;
        use windows::Win32::Storage::FileSystem::{SetFileInformationByHandle,FileDispositionInfo,FILE_DISPOSITION_INFO};
        let mut file=std::fs::OpenOptions::new().access_mode(0x80000000|0x00010000).share_mode(0).custom_flags(0x00200000).open(path).map_err(|_|"The skill source is busy; it was kept.")?;
        if !no_links(path){return Err("The skill source changed; it was kept.".into());}
        let mut bytes=Vec::new();
        (&mut file).take(512*1024+1).read_to_end(&mut bytes).map_err(|_|"Cannot read this skill source.")?;
        if bytes.len()>512*1024||bytes_digest(&bytes)!=expected{return Err("The skill source changed; read it again before deleting.".into());}
        crate::skillsfs::private_source_neutral(std::str::from_utf8(&bytes).map_err(|_|"The private skill source is not UTF-8.")?)?;
        let disposition=FILE_DISPOSITION_INFO{DeleteFile:true.into()};
        unsafe{SetFileInformationByHandle(windows::Win32::Foundation::HANDLE(file.as_raw_handle()),FileDispositionInfo,&disposition as *const _ as *const std::ffi::c_void,std::mem::size_of_val(&disposition) as u32)}.map_err(|_|"Could not remove this skill source; it was kept.")?;
        drop(file);
        if !matches!(path.try_exists(),Ok(false)){return Err("Removal could not be verified. Inspect the skill before retrying.".into());}
        Ok(json!({"deleted":true,"cliCopiesRemoved":false}))
    }
}

#[cfg(test)] mod tests {
    use super::*;
    fn fixture(label:&str)->std::path::PathBuf {
        let root=std::env::temp_dir().join(format!("spale-content-{label}-{}",crate::core::new_uuid()));std::fs::create_dir(&root).unwrap();root
    }
    #[test] fn automation_content_hub_discovery_is_bounded_and_read_only(){
        let root=fixture("discovery");
        std::fs::create_dir_all(root.join("first/.spalememory")).unwrap();
        std::fs::write(root.join("first/.spalememory/private.md"),b"PRIVATE NOTE BODY").unwrap();
        std::fs::create_dir_all(root.join("second/nested/.spalememory")).unwrap();
        std::fs::create_dir_all(root.join("unrelated/.other-memory")).unwrap();
        std::fs::create_dir_all(root.join("node_modules/hidden/.spalememory")).unwrap();
        let shallow=discover_at(&root,"known",1,100).unwrap();
        assert_eq!(shallow["hubs"].as_array().unwrap().len(),1);assert_eq!(shallow["hubs"][0]["relativePath"],"first");
        assert!(!shallow.to_string().contains("PRIVATE NOTE BODY"));
        let all=discover_at(&root,"known",4,100).unwrap();assert_eq!(all["hubs"].as_array().unwrap().len(),2);
        let limited=discover_at(&root,"known",4,1).unwrap();assert_eq!(limited["hubs"].as_array().unwrap().len(),1);assert_eq!(limited["truncated"],true);
        assert!(root.join("unrelated/.other-memory").is_dir());assert!(!root.join("unrelated/.spalememory").exists());
        std::fs::remove_dir_all(root).unwrap();
    }
    #[test] fn automation_content_hub_selection_cannot_leave_known_source(){
        let root=fixture("selection");assert_eq!(relative_hub(&root,".").unwrap(),root);
        assert_eq!(relative_hub(&root,"one/two").unwrap(),root.join("one/two"));
        for bad in ["","..","../outside","one/../outside","/outside","C:/outside","one\\outside","one//two","one.","one "]{assert!(relative_hub(&root,bad).is_err(),"{bad}");}
        assert!(existing_hub_identity(&root).is_err());std::fs::create_dir(root.join(".spalememory")).unwrap();assert!(existing_hub_identity(&root).is_ok());
        std::fs::remove_dir_all(root).unwrap();
    }
    #[test] fn automation_content_skill_sources_are_named_bounded_and_stale_checked(){
        let root=fixture("sources");let path=root.join("Mixed_Case Skill/SKILL.md");std::fs::create_dir(path.parent().unwrap()).unwrap();
        std::fs::write(&path,b"---\nname: example\n---\nPRIVATE SOURCE INSTRUCTIONS").unwrap();
        let listed=skill_sources_at(&root,&json!({})).unwrap();assert_eq!(listed["sources"].as_array().unwrap().len(),1);assert!(!listed.to_string().contains("PRIVATE SOURCE INSTRUCTIONS"));
        let row=&listed["sources"][0];let input=json!({"sourceId":row["sourceId"],"expectedSourceRevision":row["sourceRevision"]});
        let selected=selected_source_at(&root,&input).unwrap();let read=read_source(&selected).unwrap();assert!(read["content"].as_str().unwrap().contains("PRIVATE SOURCE INSTRUCTIONS"));
        assert_eq!(std::fs::read_to_string(&path).unwrap(),read["content"].as_str().unwrap());
        assert!(selected_source_at(&root,&json!({"sourceId":"invented","expectedSourceRevision":row["sourceRevision"]})).is_err());
        std::fs::write(&path,b"changed source").unwrap();assert!(selected_source_at(&root,&input).is_err());
        std::fs::write(&path,vec![b'x';128*1024+1]).unwrap();assert!(skill_sources_at(&root,&json!({})).unwrap()["sources"].as_array().unwrap().is_empty());
        std::fs::remove_dir_all(root).unwrap();
    }
    #[cfg(windows)]
    #[test] fn automation_content_skill_sources_refuse_hard_links(){
        let root=fixture("source-links");let path=root.join("linked/SKILL.md");std::fs::create_dir(path.parent().unwrap()).unwrap();
        let other=root.join("outside.txt");std::fs::write(&other,b"private").unwrap();std::fs::hard_link(&other,&path).unwrap();
        assert!(skill_sources_at(&root,&json!({})).unwrap()["sources"].as_array().unwrap().is_empty());assert_eq!(crate::skillsfs::read_selected_source(&path)["success"],false);
        std::fs::remove_dir_all(root).unwrap();
    }
    #[test] fn automation_content_private_delete_refuses_placement_tagged_sources(){
        let root=fixture("private-delete-tags");let path=root.join("draft.spaleskills");let text=b"---\nprogram: claude\n---\ninstructions";std::fs::write(&path,text).unwrap();
        assert!(delete_skill_draft_at(&path,&bytes_digest(text)).is_err());assert_eq!(std::fs::read(&path).unwrap(),text);std::fs::remove_dir_all(root).unwrap();
    }
    #[test] fn automation_content_skill_namespaces_are_finite_and_selection_bound(){
        let root=fixture("source-namespaces");let path=root.join("example/SKILL.md");std::fs::create_dir(path.parent().unwrap()).unwrap();std::fs::write(&path,b"reviewed source").unwrap();
        let default=skill_sources_at(&root,&json!({})).unwrap();let mut ids=std::collections::HashSet::new();
        for source in ["user_claude","user_codex","user_agents","project_claude","project_agents"]{
            let input=json!({"source":source});let listed=skill_sources_at(&root,&input).unwrap();let row=&listed["sources"][0];
            assert_eq!(row["sourceKind"],source);assert!(ids.insert(row["sourceId"].clone().to_string()));
            let select=json!({"source":source,"sourceId":row["sourceId"],"expectedSourceRevision":row["sourceRevision"]});assert!(selected_source_at(&root,&select).is_ok());
            if source!="user_claude"{let wrong=json!({"sourceId":row["sourceId"],"expectedSourceRevision":row["sourceRevision"]});assert!(selected_source_at(&root,&wrong).is_err());}
        }
        assert_eq!(default["sources"][0]["sourceKind"],"user_claude");
        for bad in [json!({"source":"../../private"}),json!({"source":null}),json!({"source":"custom"})]{assert!(skill_namespace(&bad).is_err());}
        assert_eq!(skill_root(&json!({"source":"project_agents"}),root.to_str().unwrap()).unwrap(),root.join(".agents/skills"));
        assert!(skill_root(&json!({"source":"project_agents"}),"relative").is_err());std::fs::remove_dir_all(root).unwrap();
    }
    #[test] fn automation_content_export_preserves_existing_files_and_rejects_other_formats(){
        let root=std::env::temp_dir().join(format!("spale-content-{}",crate::core::new_uuid()));std::fs::create_dir(&root).unwrap();
        let path=root.join("note.md");assert!(export_note_at(&path,"markdown","# First").is_ok());
        assert!(export_note_at(&path,"markdown","overwrite").is_err());assert_eq!(std::fs::read_to_string(&path).unwrap(),"# First");
        assert!(export_note_at(&root.join("note.exe"),"markdown","text").is_err());assert!(export_note_at(&root.join("note.html"),"pdf","text").is_err());
        std::fs::remove_dir_all(root).unwrap();
    }
    #[test] fn automation_content_layout_scope_revisions_and_bounds(){
        let first=layout_from_graph("one",json!({"nodes":[{"id":"b","hub":"one","x":1,"y":2},{"id":"secret","hub":"two"}]}));
        assert_eq!(first["nodes"].as_array().unwrap().len(),1);
        assert!(positions(&first,&json!([{"id":"b","x":-10,"y":20}])).is_ok());
        for items in [json!([{"id":"secret","x":0,"y":0}]),json!([{"id":"b","x":100001,"y":0}]),json!([{"id":"b","x":0.5,"y":0}]),json!([{"id":"b","x":0,"y":0},{"id":"b","x":1,"y":1}])]{assert!(positions(&first,&items).is_err());}
        let changed=layout_from_graph("one",json!({"nodes":[{"id":"b","hub":"one","x":2,"y":2}]}));assert_ne!(first["revision"],changed["revision"]);
    }
    #[cfg(windows)]
    #[test] fn automation_content_skill_delete_rejects_stale_bytes_and_keeps_neighbors(){
        let root=std::env::temp_dir().join(format!("spale-skill-delete-{}",crate::core::new_uuid()));std::fs::create_dir(&root).unwrap();
        let path=root.join("draft.spaleskills");std::fs::write(&path,b"instructions").unwrap();std::fs::write(root.join("neighbor.md"),b"keep").unwrap();
        assert!(delete_skill_draft_at(&path,&"0".repeat(64)).is_err());assert!(path.exists());
        assert!(delete_skill_draft_at(&path,&bytes_digest(b"instructions")).is_ok());assert!(!path.exists());assert_eq!(std::fs::read(root.join("neighbor.md")).unwrap(),b"keep");
        std::fs::remove_dir_all(root).unwrap();
    }
}
