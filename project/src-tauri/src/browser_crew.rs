use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

const LOOK_EVERY: Duration = Duration::from_millis(200);
const MOST_READ: u64 = 8 * 1024 * 1024;
pub const DONE: &str = "done";
const THINKING: &str = "thinking";
pub const IDLE: &str = "Idle";
pub const BUILDING: &str = "Building";

pub const NAMES: [&str; 60] = [
    "Max", "Leo", "Finn", "Cole", "Jude", "Kai", "Rex", "Beau", "Zane", "Cruz", "Reed", "Wade", "Hugo", "Otto", "Jax", "Dean", "Knox", "Seth", "Milo", "Ezra",
    "Abel", "Enzo", "Theo", "Gus", "Levi", "Cy", "Roan", "Tate", "Bo", "Nico", "Mia", "Ivy", "Ava", "Zoe", "Lux", "Nova", "Luna", "Cleo", "Elle", "Wren",
    "Faye", "Iris", "Juno", "Rey", "Vera", "Esme", "Nell", "Sage", "Remy", "Thea", "Lena", "Gia", "Bree", "Cora", "Dara", "Nia", "Lia", "Eve", "Mae", "Wynn",
];

#[derive(Debug, PartialEq)]
pub struct Seen {
    pub worker: String,
    pub job: String,
    pub tool: String,
    pub input: Value,
}

fn base(path: &str) -> &str {
    path.rsplit(['\\', '/']).next().unwrap_or(path)
}

pub fn file_of(input: &Value) -> Option<&str> {
    ["file_path", "notebook_path", "path"].iter().find_map(|key| input[*key].as_str()).filter(|f| !f.is_empty())
}

pub fn code_of(input: &Value) -> &str {
    input["new_string"].as_str().or(input["content"].as_str()).or(input["edits"][0]["new_string"].as_str()).unwrap_or("")
}

pub fn writes(tool: &str) -> bool {
    matches!(tool, "Edit" | "Write" | "MultiEdit" | "NotebookEdit")
}

pub fn in_browser(tool: &str, input: &Value) -> bool {
    matches!(tool, "Bash" | "PowerShell") && input["command"].as_str().is_some_and(|c| c.contains("agent-browser"))
}

pub fn shown(label: &str) -> String {
    let known = crate::i18n::text(label);
    if known != label {
        return known;
    }
    ["Opening", "Reading", "Editing"]
        .iter()
        .find_map(|verb| {
            let rest = label.strip_prefix(verb)?.strip_prefix(' ')?;
            Some(crate::i18n::fill(&format!("{verb} {{0}}"), &[rest]))
        })
        .unwrap_or(known)
}

pub fn words(tool: &str, input: &Value) -> String {
    let file = || file_of(input).map_or("a file", base).to_string();
    match tool {
        "Read" => format!("Reading {}", file()),
        t if writes(t) => format!("Editing {}", file()),
        "Grep" | "Glob" => "Searching the code".into(),
        "WebFetch" | "WebSearch" => "Looking something up".into(),
        "Agent" | "Task" | "Workflow" => "Starting helpers".into(),
        "Bash" | "PowerShell" => {
            let command = input["command"].as_str().unwrap_or("");
            if command.contains("agent-browser") {
                "Using the page".into()
            } else if ["astro ", "npm ", "pnpm ", "vite", "cargo ", "yarn "].iter().any(|word| command.contains(word)) {
                "Running a build".into()
            } else {
                "Running a command".into()
            }
        }
        _ => "Thinking".into(),
    }
}

fn said(line: &Value) -> Vec<(String, Value)> {
    let message = &line["message"];
    let Some(blocks) = message["content"].as_array() else {
        return Vec::new();
    };
    match line["type"].as_str() {
        Some("assistant") if blocks.iter().any(|b| b["type"] == "tool_use" && b["name"] == "StructuredOutput") => vec![(DONE.to_string(), json!({}))],
        Some("assistant") => {
            let mut out: Vec<(String, Value)> = blocks.iter().filter(|b| b["type"] == "tool_use").filter_map(|b| Some((b["name"].as_str()?.to_string(), b["input"].clone()))).collect();
            if out.is_empty() {
                out.push((if message["stop_reason"] == "end_turn" { DONE } else { THINKING }.to_string(), json!({})));
            }
            out
        }
        Some("user") if blocks.iter().any(|b| b["text"].as_str().is_some_and(|text| text.starts_with("[Request interrupted"))) => vec![(DONE.to_string(), json!({}))],
        Some("user") if blocks.iter().any(|b| b["type"] == "tool_result") => vec![(THINKING.to_string(), json!({}))],
        _ => Vec::new(),
    }
}

struct Log {
    offset: u64,
    rest: Vec<u8>,
    worker: String,
    job: String,
    over: bool,
}

impl Log {
    fn grown(&mut self, path: &Path) -> Vec<Value> {
        let Ok(size) = std::fs::metadata(path).map(|m| m.len()) else { return Vec::new() };
        if size <= self.offset {
            return Vec::new();
        }
        let Ok(mut file) = std::fs::File::open(path) else { return Vec::new() };
        if file.seek(SeekFrom::Start(self.offset)).is_err() {
            return Vec::new();
        }
        let mut more = Vec::new();
        let Ok(read) = file.take(MOST_READ).read_to_end(&mut more) else { return Vec::new() };
        self.offset += read as u64;
        self.rest.extend_from_slice(&more);
        let Some(end) = self.rest.iter().rposition(|byte| *byte == b'\n') else { return Vec::new() };
        let tail = self.rest.split_off(end + 1);
        let whole = std::mem::replace(&mut self.rest, tail);
        whole.split(|byte| *byte == b'\n').filter_map(|line| serde_json::from_slice(line).ok()).collect()
    }
}

fn job_of(log: &Path) -> String {
    let meta = log.with_extension("meta.json");
    std::fs::read(meta).ok().and_then(|raw| serde_json::from_slice::<Value>(&raw).ok()).and_then(|m| m["description"].as_str().map(str::to_string)).unwrap_or_default()
}

fn helpers(dir: &Path, found: &mut Vec<PathBuf>) {
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    for entry in entries.flatten() {
        let path = entry.path();
        match entry.file_type() {
            Ok(kind) if kind.is_dir() => helpers(&path, found),
            Ok(kind) if kind.is_file() => {
                let name = entry.file_name();
                let name = name.to_string_lossy();
                if name.starts_with("agent-") && name.ends_with(".jsonl") {
                    found.push(path);
                }
            }
            _ => {}
        }
    }
}

pub fn follow(transcript: PathBuf, ended: Arc<AtomicBool>, tell: impl Fn(Seen) + Send + 'static) {
    std::thread::spawn(move || {
        let folder = transcript.with_extension("").join("subagents");
        let mut logs: HashMap<PathBuf, Log> = HashMap::new();
        let length = |path: &Path| std::fs::metadata(path).map_or(0, |m| m.len());
        logs.insert(transcript.clone(), Log { offset: length(&transcript), rest: Vec::new(), worker: String::new(), job: String::new(), over: false });
        let mut known = Vec::new();
        helpers(&folder, &mut known);
        for path in known {
            let worker = helper_id(&path);
            let offset = length(&path);
            logs.insert(path.clone(), Log { offset, rest: Vec::new(), worker, job: String::new(), over: false });
        }
        while !ended.load(Ordering::SeqCst) {
            std::thread::sleep(LOOK_EVERY);
            let mut found = Vec::new();
            helpers(&folder, &mut found);
            for path in found {
                logs.entry(path).or_insert_with_key(|path| Log { offset: 0, rest: Vec::new(), worker: helper_id(path), job: job_of(path), over: false });
            }
            for (path, log) in logs.iter_mut() {
                let lines = log.grown(path);
                if lines.is_empty() {
                    continue;
                }
                if log.job.is_empty() && !log.worker.is_empty() {
                    log.job = job_of(path);
                }
                for line in &lines {
                    for (tool, input) in said(line) {
                        if !log.worker.is_empty() {
                            if tool == THINKING && log.over {
                                continue;
                            }
                            log.over = tool == DONE;
                        }
                        tell(Seen { worker: log.worker.clone(), job: log.job.clone(), tool, input });
                    }
                }
            }
        }
    });
}

pub fn homes() -> Vec<PathBuf> {
    let mut out: Vec<PathBuf> = std::env::var_os("CLAUDE_CONFIG_DIR").map(PathBuf::from).into_iter().collect();
    if let Some(home) = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME")) {
        out.push(PathBuf::from(home).join(".claude"));
    }
    if let Ok(accounts) = std::fs::read_dir(crate::core::user_data_path().join("cli-accounts")) {
        out.extend(accounts.flatten().map(|account| account.path()));
    }
    out
}

pub fn newest_log(folder: &str, homes: &[PathBuf]) -> Option<PathBuf> {
    let slugs: Vec<String> = Path::new(folder).ancestors().map(|up| up.to_string_lossy().trim_end_matches(['\\', '/']).chars().map(|c| if c.is_ascii_alphanumeric() { c } else { '-' }).collect()).collect();
    slugs
        .iter()
        .flat_map(|slug| homes.iter().filter_map(move |home| std::fs::read_dir(home.join("projects").join(slug)).ok()))
        .flatten()
        .flatten()
        .map(|entry| entry.path())
        .filter(|path| path.extension().is_some_and(|e| e == "jsonl"))
        .filter_map(|path| Some((std::fs::metadata(&path).ok()?.modified().ok()?, path)))
        .max_by_key(|(at, _)| *at)
        .map(|(_, path)| path)
}

fn helper_id(path: &Path) -> String {
    path.file_stem().map(|s| s.to_string_lossy().trim_start_matches("agent-").to_string()).unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_a_tool_is_doing_is_said_in_plain_words() {
        assert_eq!(words("Read", &json!({"file_path":"F:\\site\\src\\hero.css"})), "Reading hero.css");
        assert_eq!(words("Edit", &json!({"file_path":"F:/site/index.html"})), "Editing index.html");
        assert_eq!(words("Grep", &json!({})), "Searching the code");
        assert_eq!(words("Bash", &json!({"command":"agent-browser click @e2"})), "Using the page");
        assert_eq!(words("Bash", &json!({"command":"npm run build"})), "Running a build");
        assert_eq!(words("Bash", &json!({"command":"cat secret.txt"})), "Running a command", "a command itself is never shown");
        assert_eq!(words("mcp__something__else", &json!({})), "Thinking");
    }

    #[test]
    fn a_log_line_gives_its_tools_and_says_when_it_is_over() {
        let tool = json!({"type":"assistant","message":{"content":[{"type":"text","text":"ok"},{"type":"tool_use","name":"Edit","input":{"file_path":"a.css"}}]}});
        assert_eq!(said(&tool), vec![("Edit".to_string(), json!({"file_path":"a.css"}))]);
        let result = json!({"type":"user","message":{"content":[{"type":"tool_result","content":"done"}]}});
        assert_eq!(said(&result)[0].0, THINKING);
        let end = json!({"type":"assistant","message":{"stop_reason":"end_turn","content":[{"type":"text","text":"All done."}]}});
        assert_eq!(said(&end)[0].0, DONE);
        let stopped = json!({"type":"user","message":{"content":[{"type":"text","text":"[Request interrupted by user]"}]}});
        assert_eq!(said(&stopped)[0].0, DONE);
        let answer = json!({"type":"assistant","message":{"stop_reason":"tool_use","content":[{"type":"tool_use","name":"StructuredOutput","input":{}}]}});
        assert_eq!(said(&answer)[0].0, DONE);
        assert!(said(&json!({"type":"user","message":{"content":"a prompt"}})).is_empty());
        assert!(said(&json!({"type":"system"})).is_empty());
    }

    #[test]
    fn a_folder_leads_to_the_conversation_running_in_it() {
        let home = std::env::temp_dir().join(format!("spale-crew-home-{}", std::process::id()));
        let folder = home.join("projects").join("F--demo-focus-test-preview-live");
        std::fs::create_dir_all(&folder).unwrap();
        std::fs::write(folder.join("old.jsonl"), "").unwrap();
        std::thread::sleep(Duration::from_millis(30));
        std::fs::write(folder.join("new.jsonl"), "").unwrap();
        std::fs::write(folder.join("notes.txt"), "").unwrap();
        let found = newest_log("F:\\demo\\focus-test\\preview\\live", std::slice::from_ref(&home));
        assert_eq!(found.unwrap().file_name().unwrap(), "new.jsonl");
        let deeper = newest_log("F:\\demo\\focus-test\\preview\\live\\spale\\parts", std::slice::from_ref(&home));
        assert_eq!(deeper.unwrap().file_name().unwrap(), "new.jsonl", "a walk into a subfolder keeps the log");
        assert!(newest_log("F:\\elsewhere", std::slice::from_ref(&home)).is_none());
        std::fs::remove_dir_all(&home).unwrap();
    }

    #[test]
    fn only_a_whole_line_is_read_and_each_once() {
        let path = std::env::temp_dir().join(format!("spale-crew-line-{}.jsonl", std::process::id()));
        std::fs::write(&path, "{\"a\":1}\n{\"b\":").unwrap();
        let mut log = Log { offset: 0, rest: Vec::new(), worker: String::new(), job: String::new(), over: false };
        assert_eq!(log.grown(&path), vec![json!({"a":1})]);
        assert!(log.grown(&path).is_empty());
        std::fs::write(&path, "{\"a\":1}\n{\"b\":2}\n").unwrap();
        assert_eq!(log.grown(&path), vec![json!({"b":2})]);
        std::fs::remove_file(&path).unwrap();
    }

    #[test]
    fn a_new_helper_is_heard_and_history_is_not() {
        let dir = std::env::temp_dir().join(format!("spale-crew-{}", std::process::id()));
        let flow = dir.join("session/subagents/workflows/wf_1");
        std::fs::create_dir_all(&flow).unwrap();
        let root = dir.join("session.jsonl");
        std::fs::write(&root, "{\"type\":\"assistant\",\"message\":{\"content\":[{\"type\":\"tool_use\",\"name\":\"Read\",\"input\":{\"file_path\":\"old.css\"}}]}}\n").unwrap();
        let ended = Arc::new(AtomicBool::new(false));
        let (send, heard) = std::sync::mpsc::channel();
        follow(root, ended.clone(), move |seen| {
            let _ = send.send(seen);
        });
        std::thread::sleep(Duration::from_millis(300));
        std::fs::write(flow.join("agent-abc.meta.json"), "{\"description\":\"02 Hero\"}").unwrap();
        std::fs::write(flow.join("agent-abc.jsonl"), "{\"type\":\"assistant\",\"message\":{\"content\":[{\"type\":\"tool_use\",\"name\":\"Edit\",\"input\":{\"file_path\":\"hero.css\"}}]}}\n").unwrap();
        let seen = heard.recv_timeout(Duration::from_secs(3)).expect("the helper is heard");
        ended.store(true, Ordering::SeqCst);
        assert_eq!((seen.worker.as_str(), seen.job.as_str(), seen.tool.as_str()), ("abc", "02 Hero", "Edit"));
        std::thread::sleep(Duration::from_millis(300));
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
