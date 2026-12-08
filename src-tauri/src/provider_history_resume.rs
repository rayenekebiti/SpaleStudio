use super::*;
const LAUNCH_WINDOW_MS: i64 = 30_000;
const MAX_RESUME_HEADERS: usize = 64;

#[derive(Clone, Debug)]
pub struct Launch {
    pub archive: String,
    pub created: i64,
    pub cwd: String,
    pub native: Option<String>,
    pub prompted: bool,
}
#[derive(Debug)]
pub struct Resolution {
    pub status: &'static str,
    pub native: Option<String>,
    pub cwd: Option<String>,
    pub matched_archive: Option<String>,
    pub conversation_evidence: Option<&'static str>,
}
impl Resolution {
    pub fn status(status: &'static str) -> Self { Self { status, native: None, cwd: None, matched_archive: None, conversation_evidence: None } }
    fn verified(id: &str, cwd: &str) -> Self { Self { status: "verified", native: Some(id.into()), cwd: Some(cwd.into()), matched_archive: None, conversation_evidence: None } }
    pub fn with_conversation_evidence(mut self, known_native: Option<&str>, launches: &[Launch], complete: bool) -> Self {
        self.conversation_evidence = if complete && self.status == "unpersisted" {
            Some("none")
        } else if known_native.is_some_and(|id| !id.is_empty()) || self.native.is_some()
            || launches.iter().any(|launch| launch.prompted || launch.native.as_ref().is_some_and(|id| !id.is_empty())) {
            Some("recorded")
        } else if complete && !launches.is_empty() {
            Some("unknown")
        } else {
            None
        };
        self
    }
}
struct Identity { cwd: String, created: i64 }

fn identity(root: &Path, item: &Candidate, provider: &str) -> Result<Identity> {
    let file = open_confined(root, &item.path)?;
    let mut reader = BufReader::new(file.take(HEAD_BYTES as u64));
    let mut line = Vec::new();
    loop {
        line.clear();
        if reader.read_until(b'\n', &mut line).map_err(|_| "Provider metadata is unavailable")? == 0 { break; }
        if !line.ends_with(b"\n") { break; }
        let Ok(value) = serde_json::from_slice::<Value>(&line) else { continue };
        if provider == "codex" {
            if value["type"] != "session_meta" { return Err("Codex metadata is incomplete".into()); }
            let p = &value["payload"];
            if p["id"].as_str().or_else(|| p["session_id"].as_str()) != Some(&item.id) { return Err("Provider session identity mismatch".into()); }
            let cwd = p["cwd"].as_str().filter(|v| !v.is_empty() && v.len() <= 32768 && !v.chars().any(char::is_control)).ok_or("Provider folder is unavailable")?;
            let created = timestamp(p.get("timestamp").or_else(|| value.get("timestamp")));
            if created <= 0 { return Err("Provider start time is unavailable".into()); }
            return Ok(Identity { cwd: cwd.into(), created });
        }
        if let Some(id) = value["sessionId"].as_str() {
            if id != item.id { return Err("Provider session identity mismatch".into()); }
            if !matches!(value["type"].as_str(), Some("user" | "assistant")) { continue; }
            let cwd = value["cwd"].as_str().filter(|v| !v.is_empty() && v.len() <= 32768 && !v.chars().any(char::is_control)).ok_or("Provider folder is unavailable")?;
            return Ok(Identity { cwd: cwd.into(), created: timestamp(value.get("timestamp")) });
        }
    }
    Err("No persisted conversation metadata is available".into())
}

const CLAUDE_LOCAL_COMMANDS: &[&str] = &["usage", "cost", "status", "stats", "context", "model", "effort", "fast",
    "config", "settings", "theme", "help", "doctor", "permissions", "allowed-tools", "hooks", "mcp", "agents", "ide",
    "terminal-setup", "vim", "privacy-settings", "release-notes", "rate-limit-options", "extra-usage", "upgrade",
    "login", "logout", "exit", "quit", "output-style", "plugin", "plugins"];
fn claude_local_command(display: Option<&str>) -> bool {
    let Some(name) = display.and_then(|text| text.trim().strip_prefix('/')) else { return false };
    let name = name.split_whitespace().next().unwrap_or("");
    CLAUDE_LOCAL_COMMANDS.contains(&name)
}
fn claude_prompt_recorded(homes: &Homes, id: &str) -> Option<bool> {
    let root = canonical_root(homes.claude.parent()?).ok()?;
    let path = root.join("history.jsonl");
    if !path.exists() { return Some(false); }
    let file = open_confined(&root, &path).ok()?;
    if file.metadata().ok()?.len() > INDEX_BYTES as u64 { return None; }
    let mut reader = BufReader::new(file.take(INDEX_BYTES as u64));
    let mut line = Vec::new();
    loop {
        line.clear();
        if reader.read_until(b'\n', &mut line).ok()? == 0 { break; }
        if !line.ends_with(b"\n") { return None; }
        let value: Value = serde_json::from_slice(&line).ok()?;
        if value["sessionId"].as_str() == Some(id) && !claude_local_command(value["display"].as_str()) { return Some(true); }
    }
    Some(false)
}
fn unpersisted_claude(homes: &Homes, id: &str, launches: &[Launch]) -> bool {
    if launches.is_empty() || launches.iter().any(|l| l.prompted) || !launches.iter().any(|l| l.native.as_deref() == Some(id)) { return false; }
    let Some(config) = homes.claude.parent() else { return false };
    let Ok(root) = canonical_root(config) else { return false };
    let env = root.join("session-env").join(id);
    confined(&root, &env).is_ok_and(|p| p.is_dir()) && claude_prompt_recorded(homes, id) == Some(false)
}
fn matches_launch(created: i64, launch: &Launch) -> bool {
    launch.created > 0 && created >= launch.created && created - launch.created <= LAUNCH_WINDOW_MS
}
fn matching_filename_time(item: &Candidate, launches: &[Launch]) -> bool {
    let name = item.path.file_name().and_then(|v| v.to_str()).unwrap_or("");
    let local_time = name.get(8..27).map(crate::agentusage::iso_ms).unwrap_or(0);
    local_time > 0 && launches.iter().any(|l| (l.created - local_time).abs() <= 14 * 3_600_000 + LAUNCH_WINDOW_MS)
}

fn discover_opencode(homes: &Homes, cwd: &str, launches: &[Launch], competitors: &[Launch]) -> Resolution {
    let Ok((db, _guard)) = sql_open(homes) else { return Resolution::status("missing") };
    let Some(first) = launches.iter().map(|l| l.created).min().filter(|t| *t > 0) else { return Resolution::status("missing") };
    let last = launches.iter().map(|l| l.created).max().unwrap_or(first).saturating_add(LAUNCH_WINDOW_MS);
    let folder = norm_cwd(cwd);
    if folder.is_empty() { return Resolution::status("missing"); }
    let Ok(sessions) = sql_sessions(&db) else { return Resolution::status("missing") };
    let Ok(mut stmt) = db.prepare(&format!("SELECT substr(id,1,129),substr(directory,1,32768),time_created FROM {sessions} WHERE parent_id IS NULL AND time_created BETWEEN ?1 AND ?2 AND lower(rtrim(replace(directory,char(92),'/'),'/'))=?3 LIMIT ?4")) else { return Resolution::status("missing") };
    let Ok(mut rows) = stmt.query(rusqlite::params![first,last,folder,(MAX_RESUME_HEADERS + 1) as i64]) else { return Resolution::status("missing") };
    let mut scanned = 0;
    let mut found = None;
    loop {
        let row = match rows.next() {
            Ok(Some(row)) => row,
            Ok(None) => break,
            Err(_) => return Resolution::status("missing"),
        };
        scanned += 1;
        if scanned > MAX_RESUME_HEADERS { return Resolution::status("ambiguous"); }
        let (Ok(id),Ok(folder),Ok(created)) = (row.get::<_,String>(0),row.get::<_,String>(1),row.get::<_,i64>(2)) else { return Resolution::status("missing") };
        if !valid_id("opencode", &id) || folder.is_empty() || folder.chars().any(char::is_control) { return Resolution::status("missing"); }
        let own: Vec<_> = launches.iter().filter(|l| norm_cwd(&l.cwd) == norm_cwd(&folder) && matches_launch(created,l)).collect();
        if own.is_empty() { continue; }
        if own.len() != 1 || found.is_some() || competitors.iter().any(|l|
            l.native.as_deref() == Some(&id) || (norm_cwd(&l.cwd) == norm_cwd(&folder) && matches_launch(created,l))) {
            return Resolution::status("ambiguous");
        }
        let mut result = Resolution::verified(&id,&folder);
        result.matched_archive = Some(own[0].archive.clone());
        found = Some(result);
    }
    found.unwrap_or_else(|| Resolution::status("missing"))
}

fn resolve_with(homes: &Homes, provider: &str, native: Option<&str>, cwd: &str,
    launches: &[Launch], competitors: &[Launch], competitors_complete: bool) -> Resolution {
    if !matches!(provider, "claude" | "codex" | "opencode") {
        return Resolution { native: native.map(str::to_owned), ..Resolution::status("unsupported") };
    }
    if let Some(id) = native {
        if !valid_id(provider, id) { return Resolution::status("missing"); }
        if provider == "opencode" {
            let Ok((db, _guard)) = sql_open(homes) else { return Resolution::status("missing") };
            let Ok(sessions) = sql_sessions(&db) else { return Resolution::status("missing") };
            let folder = db.query_row(&format!("SELECT substr(directory,1,32768) FROM {sessions} WHERE id=?1 AND parent_id IS NULL"), [id], |r| r.get::<_, String>(0));
            return match folder { Ok(folder) if !folder.is_empty() => Resolution::verified(id, &folder), _ => Resolution::status("missing") };
        }
        let root_path = homes.root(provider);
        if let Ok(root) = canonical_root(&root_path) {
            let discovery = discover(&root, provider);
            let candidates: Vec<_> = discovery.files.iter().filter(|v| v.id == id).collect();
            if candidates.len() > 1 { return Resolution::status("ambiguous"); }
            if let Some(candidate) = candidates.first() {
                return match identity(&root, candidate, provider) {
                    Ok(meta) if provider != "claude" || norm_cwd(&meta.cwd) == norm_cwd(cwd)
                        || launches.iter().any(|launch| launch.native.as_deref() == Some(id)
                            && norm_cwd(&launch.cwd) == norm_cwd(&meta.cwd)) => Resolution::verified(id, &meta.cwd),
                    _ => Resolution::status("missing"),
                };
            }
            if discovery.truncated { return Resolution::status("ambiguous"); }
        }
        if provider == "claude" && unpersisted_claude(homes, id, launches) { return Resolution::status("unpersisted"); }
        return Resolution::status("missing");
    }
    if !matches!(provider,"codex" | "opencode") { return Resolution::status("missing"); }
    if launches.is_empty() || launches.len() > 64 || !competitors_complete { return Resolution::status("ambiguous"); }
    if provider == "opencode" { return discover_opencode(homes,cwd,launches,competitors); }
    let Ok(root) = canonical_root(&homes.root(provider)) else { return Resolution::status("missing") };
    let discovery = discover(&root, provider);
    if discovery.truncated { return Resolution::status("ambiguous"); }
    let candidates: Vec<_> = discovery.files.iter().filter(|v| matching_filename_time(v, launches)).collect();
    if candidates.len() > MAX_RESUME_HEADERS { return Resolution::status("ambiguous"); }
    let mut found: Option<Resolution> = None;
    for item in candidates {
        let Ok(meta) = identity(&root, item, provider) else { continue };
        let own: Vec<_> = launches.iter().filter(|l| norm_cwd(&l.cwd) == norm_cwd(&meta.cwd) && matches_launch(meta.created, l)).collect();
        if own.is_empty() { continue; }
        if own.len() != 1 || found.is_some() || competitors.iter().any(|l|
            l.native.as_deref() == Some(&item.id) || (norm_cwd(&l.cwd) == norm_cwd(&meta.cwd) && matches_launch(meta.created, l))) {
            return Resolution::status("ambiguous");
        }
        let mut result = Resolution::verified(&item.id, &meta.cwd);
        result.matched_archive = Some(own[0].archive.clone());
        found = Some(result);
    }
    found.unwrap_or_else(|| Resolution::status("missing"))
}

pub fn resolve(provider: &str, native: Option<&str>, cwd: &str, launches: &[Launch], competitors: &[Launch], complete: bool) -> Resolution {
    match Homes::real() {
        Ok(homes) => resolve_with(&homes, provider, native, cwd, launches, competitors, complete),
        Err(_) => Resolution::status("missing"),
    }
}


pub(super) fn verify_explicit_with(homes: &Homes, provider: &str, native: &str, cwd: &str) -> std::result::Result<(), String> {
    if !matches!(provider, "claude" | "codex" | "opencode") {
        return Err("This provider does not support verified conversation reconnects.".into());
    }
    if cwd.is_empty() || cwd.len() > 32768 || cwd.chars().any(char::is_control) {
        return Err("The saved conversation working folder is invalid.".into());
    }
    let resolution = resolve_with(homes, provider, Some(native), cwd, &[], &[], true);
    if resolution.status != "verified" || resolution.native.as_deref() != Some(native) {
        return Err("The selected provider conversation is unavailable or cannot be verified.".into());
    }
    if resolution.cwd.as_deref().is_none_or(|folder| norm_cwd(folder) != norm_cwd(cwd)) {
        return Err("The selected conversation belongs to a different working folder.".into());
    }
    Ok(())
}
pub fn verify_explicit(provider: &str, native: &str, cwd: &str) -> std::result::Result<(), String> {
    verify_explicit_with(&Homes::real()?, provider, native, cwd)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    const A: &str = "11111111-2222-3333-4444-555555555555";
    const B: &str = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
    const START: i64 = 1789060138938;
    struct Fixture { homes: Homes }
    impl Fixture {
        fn new() -> Self {
            let root = std::env::temp_dir().join(format!("spale-resume-metadata-{}", crate::core::new_uuid()));
            let homes = Homes { claude: root.join("claude/projects"), codex: root.join("codex"), opencode: root.join("opencode") };
            for root in [&homes.claude, &homes.codex.join("sessions"), &homes.opencode] { std::fs::create_dir_all(root).unwrap(); }
            Self { homes }
        }
        fn launch(&self, archive: &str) -> Launch { Launch { archive: archive.into(), created: START, cwd: "D:/fixture".into(), native: None, prompted: true } }
        fn codex(&self, id: &str, timestamp: &str, cwd: &str) -> PathBuf {
            let dir = self.homes.codex.join("sessions/2026/09/11"); std::fs::create_dir_all(&dir).unwrap();
            let path = dir.join(format!("rollout-2026-09-11T01-08-59-{id}.jsonl"));
            std::fs::write(&path, format!("{}\n",json!({"type":"session_meta","payload":{"id":id,"cwd":cwd,"timestamp":timestamp}}))).unwrap(); path
        }
        fn claude(&self, id: &str, kind: &str) -> PathBuf {
            let dir = self.homes.claude.join("D--fixture"); std::fs::create_dir_all(&dir).unwrap();
            let path = dir.join(format!("{id}.jsonl"));
            std::fs::write(&path, format!("{}\n",json!({"type":kind,"sessionId":id,"cwd":"D:/fixture","timestamp":"2026-09-10T17:08:59.779Z"}))).unwrap(); path
        }
        fn resolve(&self, provider: &str, native: Option<&str>, launches: &[Launch], rivals: &[Launch]) -> Resolution {
            resolve_with(&self.homes,provider,native,"D:/fixture",launches,rivals,true)
        }
        fn opencode_db(&self) -> rusqlite::Connection {
            let db=rusqlite::Connection::open(self.homes.opencode.join("opencode.db")).unwrap();
            db.execute_batch("CREATE TABLE session(id TEXT PRIMARY KEY,directory TEXT,parent_id TEXT,time_created INTEGER);CREATE TABLE message(id TEXT);CREATE TABLE part(id TEXT);").unwrap();
            db
        }
        fn opencode(&self, db: &rusqlite::Connection, id: &str, cwd: &str, created: i64, parent: Option<&str>) {
            db.execute("INSERT INTO session VALUES(?1,?2,?3,?4)",rusqlite::params![id,cwd,parent,created]).unwrap();
        }
        fn empty_claude(&self) -> Launch {
            std::fs::create_dir_all(self.homes.claude_parent().join("session-env").join(A)).unwrap();
            Launch { native: Some(A.into()), prompted:false, ..self.launch("original") }
        }
    }
    impl Homes { fn claude_parent(&self) -> &Path { self.claude.parent().unwrap() } }
    #[test]
    fn explicit_resume_accepts_older_conversation_but_never_another_folder_or_child() {
        let f = Fixture::new();
        f.codex(A,"2020-01-01T00:00:00.000Z","D:/fixture");
        assert!(verify_explicit_with(&f.homes,"codex",A,"d:\\fixture").is_ok());
        assert!(verify_explicit_with(&f.homes,"codex",A,"D:/other").is_err());
        assert!(verify_explicit_with(&f.homes,"codex",B,"D:/fixture").is_err());
        f.claude(B,"user");
        assert!(verify_explicit_with(&f.homes,"claude",B,"D:/fixture").is_ok());
        assert!(verify_explicit_with(&f.homes,"claude",B,"D:/other").is_err());
        let db = f.opencode_db();
        f.opencode(&db,"ses_root","D:/fixture",1,None);
        f.opencode(&db,"ses_child","D:/fixture",2,Some("ses_root"));
        assert!(verify_explicit_with(&f.homes,"opencode","ses_root","D:/fixture").is_ok());
        assert!(verify_explicit_with(&f.homes,"opencode","ses_child","D:/fixture").is_err());
        assert!(verify_explicit_with(&f.homes,"kimi",A,"D:/fixture").is_err());
    }
    #[test]
    fn conversation_evidence_does_not_turn_an_untracked_welcome_into_a_lost_conversation() {
        let f = Fixture::new();
        let untouched = Launch { prompted: false, ..f.launch("welcome") };
        let result = f.resolve("codex", None, &[untouched.clone()], &[])
            .with_conversation_evidence(None, &[untouched.clone()], true);
        assert_eq!(result.status, "missing", "evidence must never authorize an unverified resume");
        assert_eq!(result.native, None);
        assert_eq!(result.conversation_evidence, Some("unknown"));
        assert_eq!(Resolution::status("ambiguous").with_conversation_evidence(None, &[untouched.clone()], true).status, "ambiguous");
        assert_eq!(Resolution::status("missing").with_conversation_evidence(None, &[untouched.clone()], false).conversation_evidence, None);
        assert_eq!(Resolution::status("missing").with_conversation_evidence(None, &[], true).conversation_evidence, None);
        assert_eq!(Resolution::status("missing").with_conversation_evidence(Some(A), &[], false).conversation_evidence, Some("recorded"));
        assert_eq!(Resolution::status("missing").with_conversation_evidence(None, &[untouched, f.launch("older-prompt")], true).conversation_evidence, Some("recorded"));
    }
    #[test]
    fn conversation_evidence_only_proven_unpersisted_overrides_a_start_hook_id() {
        let f = Fixture::new();
        let unused = f.empty_claude();
        let result = f.resolve("claude", Some(A), &[unused.clone()], &[])
            .with_conversation_evidence(Some(A), &[unused.clone()], true);
        assert_eq!(result.status, "unpersisted");
        assert_eq!(result.conversation_evidence, Some("none"));
        let missing = Resolution::status("missing").with_conversation_evidence(None, &[unused], true);
        assert_eq!(missing.conversation_evidence, Some("recorded"));
    }
    #[test]
    fn codex_missing_notify_recovers_unique_841ms_metadata_and_original_archive() {
        let f = Fixture::new(); f.codex(A,"2026-09-10T17:08:59.779Z","D:\\fixture");
        let original = f.launch("original");
        let later = Launch { created: START+3_600_000, ..f.launch("failed-resume-shell") };
        let result = f.resolve("codex",None,&[later,original],&[]);
        assert_eq!(result.status,"verified"); assert_eq!(result.native.as_deref(),Some(A));
        assert_eq!(result.matched_archive.as_deref(),Some("original"));
    }
    #[test]
    fn exact_missing_id_never_uses_other_same_folder_session() {
        let f = Fixture::new(); f.codex(B,"2026-09-10T17:08:59.779Z","D:/fixture");
        assert_eq!(f.resolve("codex",Some(A),&[f.launch("mine")],&[]).status,"missing");
    }
    #[test]
    fn competing_provider_sessions_and_parallel_studio_launches_are_ambiguous() {
        let f = Fixture::new(); f.codex(A,"2026-09-10T17:08:59.779Z","D:/fixture");
        assert_eq!(f.resolve("codex",None,&[f.launch("mine")],&[f.launch("other")]).status,"ambiguous");
        f.codex(B,"2026-09-10T17:09:00.779Z","D:/fixture");
        assert_eq!(f.resolve("codex",None,&[f.launch("mine")],&[]).status,"ambiguous");
    }
    #[test]
    fn candidate_claimed_by_another_terminal_is_rejected() {
        let f = Fixture::new(); f.codex(A,"2026-09-10T17:08:59.779Z","D:/fixture");
        let rival = Launch { native:Some(A.into()), created:START-500_000, ..f.launch("other") };
        assert_eq!(f.resolve("codex",None,&[f.launch("mine")],&[rival]).status,"ambiguous");
    }
    #[test]
    fn wrong_cwd_stale_and_before_launch_metadata_are_not_guesses() {
        for (when,cwd) in [("2026-09-10T17:08:59.779Z","D:/other"),("2026-09-10T17:09:40.779Z","D:/fixture"),("2026-09-10T17:08:57.779Z","D:/fixture")] {
            let f = Fixture::new(); f.codex(A,when,cwd);
            assert_eq!(f.resolve("codex",None,&[f.launch("mine")],&[]).status,"missing");
        }
    }
    #[test]
    fn codex_header_only_no_large_transcript_read_or_metadata_substitution() {
        let f = Fixture::new(); let path=f.codex(A,"2026-09-10T17:08:59.779Z","D:/fixture");
        let mut file=std::fs::OpenOptions::new().append(true).open(&path).unwrap(); file.write_all(&vec![b'x'; 512*1024]).unwrap();
        assert_eq!(f.resolve("codex",Some(A),&[],&[]).status,"verified");
        std::fs::write(path,format!("{}\n",json!({"type":"session_meta","payload":{"id":B,"cwd":"D:/fixture","timestamp":"2026-09-10T17:08:59.779Z"}}))).unwrap();
        assert_eq!(f.resolve("codex",Some(A),&[],&[]).status,"missing");
    }
    #[test]
    fn claude_start_hook_is_not_a_persisted_conversation() {
        let f = Fixture::new(); let launch = f.empty_claude();
        assert_eq!(f.resolve("claude",Some(A),&[launch.clone()],&[]).status,"unpersisted");
        assert_eq!(f.resolve("claude",Some(A),&[Launch { prompted:true, ..launch.clone() }],&[]).status,"missing");
        std::fs::write(f.homes.claude_parent().join("history.jsonl"),format!("{}\n",json!({"sessionId":A}))).unwrap();
        assert_eq!(f.resolve("claude",Some(A),&[launch],&[]).status,"missing");
    }
    #[test]
    fn claude_local_commands_alone_are_not_a_conversation() {
        let f = Fixture::new(); let launch = f.empty_claude();
        let index = |lines: &[&str]| std::fs::write(f.homes.claude_parent().join("history.jsonl"),
            lines.iter().map(|display| format!("{}\n",json!({"display":display,"sessionId":A}))).collect::<String>()).unwrap();
        index(&["/usage", "  /model opus", "/status"]);
        assert_eq!(f.resolve("claude",Some(A),&[launch.clone()],&[]).status,"unpersisted");
        for prompt in ["fix the build", "/review", "/usager", "/", "usage"] {
            index(&["/usage", prompt]);
            assert_eq!(f.resolve("claude",Some(A),&[launch.clone()],&[]).status,"missing", "{prompt:?} is a prompt");
        }
        std::fs::write(f.homes.claude_parent().join("history.jsonl"),format!("{}\n",json!({"display":"/usage","sessionId":B}))).unwrap();
        assert_eq!(f.resolve("claude",Some(A),&[launch],&[]).status,"unpersisted");
    }
    #[test]
    fn exact_claude_launch_survives_a_later_shell_folder_hint() {
        let f=Fixture::new();let launch=Launch {native:Some(A.into()),..f.launch("bound")};
        f.claude(A,"user");
        let result=resolve_with(&f.homes,"claude",Some(A),"D:/later-folder",&[launch.clone()],&[],true);
        assert_eq!(result.status,"verified");assert_eq!(result.cwd.as_deref(),Some("D:/fixture"));
        let unrelated=Launch {native:Some(B.into()),..launch};
        assert_eq!(resolve_with(&f.homes,"claude",Some(A),"D:/later-folder",&[unrelated],&[],true).status,"missing");
    }
    #[test]
    fn claude_conversation_record_and_cwd_are_required() {
        let f = Fixture::new(); let launch = f.empty_claude();
        let path=f.claude(A,"system");
        assert_eq!(f.resolve("claude",Some(A),&[launch.clone()],&[]).status,"missing");
        f.claude(A,"user");
        assert_eq!(f.resolve("claude",Some(A),&[launch],&[]).status,"verified");
        std::fs::write(path,format!("{}\n",json!({"type":"user","sessionId":A,"cwd":"D:/other"}))).unwrap();
        assert_eq!(f.resolve("claude",Some(A),&[],&[]).status,"missing");
    }
    #[test]
    fn missing_environment_or_incomplete_prompt_index_cannot_prove_empty_session() {
        let f=Fixture::new(); let launch=Launch { native:Some(A.into()),prompted:false,..f.launch("mine") };
        assert_eq!(f.resolve("claude",Some(A),&[launch],&[]).status,"missing");
        let launch=f.empty_claude();
        std::fs::write(f.homes.claude_parent().join("history.jsonl"),b"{unfinished").unwrap();
        assert_eq!(f.resolve("claude",Some(A),&[launch],&[]).status,"missing");
    }
    #[test]
    fn metadata_scan_cap_and_incomplete_competitor_query_fail_closed() {
        let f=Fixture::new();
        for i in 0..=MAX_RESUME_HEADERS { f.codex(&format!("{i:08x}-2222-3333-4444-555555555555"),"2026-09-10T17:08:59.779Z","D:/other"); }
        assert_eq!(f.resolve("codex",None,&[f.launch("mine")],&[]).status,"ambiguous");
        assert_eq!(resolve_with(&f.homes,"codex",None,"D:/fixture",&[f.launch("mine")],&[],false).status,"ambiguous");
    }
    #[test]
    fn opencode_missing_hook_recovers_unique_root_metadata_and_original_archive() {
        let f=Fixture::new(); let db=f.opencode_db();
        f.opencode(&db,"ses_exact","D:\\fixture",START+841,None);
        drop(db);
        let before=std::fs::read(f.homes.opencode.join("opencode.db")).unwrap();
        let later=Launch { created:START+3_600_000,..f.launch("later-failed-shell") };
        let result=f.resolve("opencode",None,&[later,f.launch("original")],&[]);
        assert_eq!(result.status,"verified");
        assert_eq!(result.native.as_deref(),Some("ses_exact"));
        assert_eq!(result.matched_archive.as_deref(),Some("original"));
        assert_eq!(std::fs::read(f.homes.opencode.join("opencode.db")).unwrap(),before,"provider database stays unchanged");
    }
    #[test]
    fn opencode_recovery_rejects_competitors_duplicate_roots_and_claimed_sessions() {
        let f=Fixture::new(); let db=f.opencode_db();
        f.opencode(&db,"ses_exact","D:/fixture",START+841,None);
        assert_eq!(f.resolve("opencode",None,&[f.launch("mine")],&[f.launch("other")]).status,"ambiguous");
        let claimed=Launch { created:START-500_000,native:Some("ses_exact".into()),..f.launch("owner") };
        assert_eq!(f.resolve("opencode",None,&[f.launch("mine")],&[claimed]).status,"ambiguous");
        assert_eq!(f.resolve("opencode",None,&[f.launch("mine"),f.launch("overlapping")],&[]).status,"ambiguous");
        f.opencode(&db,"ses_other","D:/fixture",START+1500,None);
        assert_eq!(f.resolve("opencode",None,&[f.launch("mine")],&[]).status,"ambiguous");
    }
    #[test]
    fn opencode_wrong_folder_child_stale_and_before_launch_rows_never_match() {
        for (cwd,created,parent) in [("D:/other",START+841,None),("D:/fixture",START+841,Some("ses_parent")),("D:/fixture",START-1,None),("D:/fixture",START+30_001,None)] {
            let f=Fixture::new(); let db=f.opencode_db();f.opencode(&db,"ses_unrelated",cwd,created,parent);
            assert_eq!(f.resolve("opencode",None,&[f.launch("mine")],&[]).status,"missing");
        }
    }
    #[test]
    fn opencode_known_missing_id_and_absent_prompt_tracking_never_start_fresh() {
        let f=Fixture::new(); let db=f.opencode_db();
        let launch=Launch { prompted:false,..f.launch("welcome-or-untracked-input") };
        assert_eq!(f.resolve("opencode",None,&[launch.clone()],&[]).status,"missing");
        f.opencode(&db,"ses_other","D:/fixture",START+841,None);
        assert_eq!(f.resolve("opencode",Some("ses_missing"),&[launch],&[]).status,"missing");
    }
    #[test]
    fn opencode_incomplete_competitor_evidence_and_bounded_scan_fail_closed() {
        let f=Fixture::new(); let db=f.opencode_db();
        assert_eq!(resolve_with(&f.homes,"opencode",None,"D:/fixture",&[f.launch("mine")],&[],false).status,"ambiguous");
        for i in 0..=MAX_RESUME_HEADERS { f.opencode(&db,&format!("ses_between_{i}"),"D:/fixture",START+60_000+i as i64,None); }
        let later=Launch { created:START+3_600_000,..f.launch("later") };
        assert_eq!(f.resolve("opencode",None,&[f.launch("mine"),later],&[]).status,"ambiguous");
    }
    #[test]
    fn opencode_exact_id_uses_metadata_row_without_messages() {
        let f=Fixture::new(); let db=rusqlite::Connection::open(f.homes.opencode.join("opencode.db")).unwrap();
        db.execute_batch("CREATE TABLE session(id TEXT PRIMARY KEY,directory TEXT,parent_id TEXT);CREATE TABLE message(id TEXT);CREATE TABLE part(id TEXT);INSERT INTO session VALUES('ses_exact','D:/fixture',NULL);").unwrap();
        assert_eq!(f.resolve("opencode",Some("ses_exact"),&[],&[]).status,"verified");
        assert_eq!(f.resolve("opencode",Some("ses_missing"),&[],&[]).status,"missing");
    }
}
