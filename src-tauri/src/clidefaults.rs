//! What an agent CLI uses when nothing was chosen for it: the model and the reasoning effort saved in the CLI's
//! own settings. A chat face shows these until the agent itself reports what it answered with, so the control
//! never names a level the CLI is not on.
//!
//! Read only, and only the few keys named here: nothing else of a settings file leaves this module.

use serde_json::{json, Map, Value};
use std::path::{Path, PathBuf};

const MAX_FILE_BYTES: u64 = 1024 * 1024;
const MAX_MODELS: usize = 128;

#[derive(Default, Debug, PartialEq)]
pub struct Defaults {
    pub model: Option<String>,
    /// The model last picked in the CLI's own list, where the CLI keeps that apart from the model a new
    /// conversation starts on (OpenCode). A conversation that was just switched there is on this one.
    pub picked: Option<String>,
    pub effort: Option<String>,
    /// The effort saved for one model, by the model's id as the CLI writes it.
    pub efforts: Map<String, Value>,
}

fn home() -> PathBuf {
    PathBuf::from(std::env::var("USERPROFILE").or_else(|_| std::env::var("HOME")).unwrap_or_default())
}

fn env_dir(name: &str) -> Option<PathBuf> {
    std::env::var(name).ok().filter(|s| !s.trim().is_empty()).map(PathBuf::from)
}

fn read(path: &Path) -> Option<String> {
    let meta = std::fs::metadata(path).ok()?;
    if !meta.is_file() || meta.len() > MAX_FILE_BYTES {
        return None;
    }
    std::fs::read_to_string(path).ok()
}

fn read_json(path: &Path) -> Option<Value> {
    serde_json::from_str(&read(path)?).ok()
}

/// A model id or an effort level: one short word of the characters such names are made of.
fn word(text: &str) -> Option<String> {
    let s = text.trim();
    let ok = !s.is_empty() && s.len() <= 128 && s.chars().all(|c| c.is_ascii_alphanumeric() || "._:/@[]+-".contains(c));
    ok.then(|| s.to_string())
}

fn word_of(v: &Value) -> Option<String> {
    v.as_str().and_then(word)
}

fn project_dir(cwd: &str) -> Option<PathBuf> {
    let path = PathBuf::from(cwd.trim());
    (path.is_absolute() && path.is_dir()).then_some(path)
}

/// One Claude Code settings file laid over what the files before it said.
fn claude_settings(found: &mut Defaults, settings: &Value) {
    if let Some(model) = word_of(&settings["model"]) {
        found.model = Some(model);
    }
    if let Some(effort) = word_of(&settings["effortLevel"]) {
        found.effort = Some(effort);
    }
    if let Some(per_model) = settings["modelSettings"].as_object() {
        for (id, saved) in per_model.iter().take(MAX_MODELS) {
            if let (Some(id), Some(effort)) = (word(id), word_of(&saved["effortLevel"])) {
                found.efforts.insert(id, json!(effort));
            }
        }
    }
}

/// Claude Code: `model`, `effortLevel` and `modelSettings.<id>.effortLevel`, the user's file first and the
/// project's two after it, each later file winning as Claude Code itself reads them.
fn claude(config: &Path, project: Option<&Path>) -> Defaults {
    let mut found = Defaults::default();
    let mut files = vec![config.join("settings.json")];
    if let Some(project) = project {
        files.push(project.join(".claude").join("settings.json"));
        files.push(project.join(".claude").join("settings.local.json"));
    }
    for file in files {
        if let Some(settings) = read_json(&file) {
            claude_settings(&mut found, &settings);
        }
    }
    found
}

fn toml_string(text: &str, key: &str) -> Option<String> {
    for line in text.lines() {
        let t = line.trim();
        if t.starts_with('[') {
            break;
        }
        let Some((k, v)) = t.split_once('=') else { continue };
        if k.trim() != key {
            continue;
        }
        let v = v.split('#').next().unwrap_or("").trim().trim_matches('"').trim_matches('\'').trim();
        return word(v);
    }
    None
}

/// The name of a Codex profile, which is also the name of its file: one plain word, so it cannot name a file
/// outside Codex's own folder.
pub fn profile_name(text: &str) -> Option<String> {
    let s = text.trim();
    let ok = !s.is_empty() && s.len() <= 64 && !s.starts_with(['.', '-']) && s.chars().all(|c| c.is_ascii_alphanumeric() || "._-".contains(c));
    ok.then(|| s.to_string())
}

/// Codex: `model` and `model_reasoning_effort` at the top of `config.toml`, with a profile's own two laid over
/// them. The profile is the one the agent was started on (`named`, from its command line: `codex -p work`), or
/// else the one `config.toml` names as in use (`profile = "work"`). A profile started by name is a file of its
/// own beside `config.toml`, `work.config.toml` (`layer`); older versions keep it as the `[profiles.work]` table
/// of `config.toml`. It is where Codex's own model picker saves while the profile is on.
fn codex_config(text: &str, named: Option<&str>, layer: Option<&str>) -> Defaults {
    let (mut model, mut effort) = (toml_string(text, "model"), toml_string(text, "model_reasoning_effort"));
    if let Some(name) = named.map(str::to_string).or_else(|| toml_string(text, "profile")) {
        if let Ok(doc) = text.parse::<toml_edit::DocumentMut>() {
            let own = |key: &str| doc.get("profiles").and_then(|all| all.get(&name)).and_then(|profile| profile.get(key))
                .and_then(|value| value.as_str()).and_then(word);
            model = own("model").or(model);
            effort = own("model_reasoning_effort").or(effort);
        }
    }
    if let Some(layer) = layer.filter(|_| named.is_some()) {
        model = toml_string(layer, "model").or(model);
        effort = toml_string(layer, "model_reasoning_effort").or(effort);
    }
    Defaults { model, picked: None, effort, efforts: Map::new() }
}

fn codex(codex_home: &Path, profile: Option<&str>) -> Defaults {
    let text = read(&codex_home.join("config.toml"));
    let layer = profile.and_then(|name| read(&codex_home.join(format!("{name}.config.toml"))));
    if text.is_none() && layer.is_none() {
        return Defaults::default();
    }
    codex_config(text.as_deref().unwrap_or(""), profile, layer.as_deref())
}

/// A config file as OpenCode writes one: JSON that may carry comments, trailing commas and a byte order mark.
fn jsonc(text: &str) -> Option<Value> {
    serde_json::from_str(&crate::mcp::strip_jsonc(text.trim_start_matches('\u{feff}'))).ok().filter(Value::is_object)
}

/// The name of an OpenCode agent, which is also the name of its file.
fn agent_name(text: &str) -> Option<String> {
    let s = text.trim();
    let ok = !s.is_empty() && s.len() <= 64 && !s.starts_with('.') && s.chars().all(|c| c.is_ascii_alphanumeric() || "._-".contains(c));
    ok.then(|| s.to_string())
}

/// A model as OpenCode's config names it: `provider/model`, or the two apart with the variant beside them.
fn opencode_model(v: &Value) -> Option<(String, Option<String>)> {
    if let Some(text) = v.as_str() {
        return word(text).filter(|id| id.split_once('/').is_some_and(|(provider, model)| !provider.is_empty() && !model.is_empty())).map(|id| (id, None));
    }
    let (provider, model) = (word_of(&v["providerID"])?, word_of(&v["model"]).or_else(|| word_of(&v["modelID"]))?);
    Some((format!("{provider}/{model}"), word_of(&v["variant"])))
}

/// One key of the block an agent's own file opens with.
fn front_matter(text: &str, key: &str) -> Option<String> {
    let mut lines = text.trim_start_matches('\u{feff}').lines();
    if lines.next()?.trim() != "---" {
        return None;
    }
    for line in lines.take(200) {
        let line = line.trim_end();
        if line.trim() == "---" {
            break;
        }
        let Some((name, value)) = line.split_once(':') else { continue };
        if name == key {
            return Some(value.trim().trim_matches('"').trim_matches('\'').trim().to_string());
        }
    }
    None
}

/// OpenCode starts a new conversation on the model of its agent, then on the `model` of its config, and only
/// then on the one last picked in its terminal: the order its own model list follows. `configs` are its config
/// files with the one nearest the project last, `agent_text` the text of an agent's own file by its name.
fn opencode_defaults(state: Option<&Value>, configs: &[Value], agent_text: &dyn Fn(&str) -> Option<String>) -> Defaults {
    let mut found = state.map(opencode_state).unwrap_or_default();
    found.picked = found.model.clone();
    let setting = |key: &str| configs.iter().rev().map(|doc| &doc[key]).find(|v| !v.is_null());
    let agent = setting("default_agent").and_then(Value::as_str).and_then(agent_name).unwrap_or_else(|| "build".to_string());
    let of_agent = configs.iter().rev().map(|doc| &doc["agent"][agent.as_str()]["model"]).find(|v| !v.is_null()).and_then(opencode_model)
        .or_else(|| agent_text(&agent).and_then(|text| front_matter(&text, "model")).and_then(|model| opencode_model(&json!(model))));
    if let Some((model, variant)) = of_agent.or_else(|| setting("model").and_then(opencode_model)) {
        // The variant picked for a model in the terminal wins over the one written beside it in a config.
        if let Some(variant) = variant {
            found.efforts.entry(model.clone()).or_insert(json!(variant));
        }
        found.model = Some(model);
    }
    found
}

const OPENCODE_CONFIGS: [&str; 2] = ["opencode.jsonc", "opencode.json"];
const OPENCODE_AGENTS: [&str; 2] = ["agents", "agent"];

/// OpenCode on this computer: its state file, its own config folder, and the config of the project up to the
/// root of its repository.
fn opencode(state: &Path, config: &Path, project: Option<&Path>) -> Defaults {
    let saved = read_json(&state.join("opencode").join("model.json"));
    // Where a config file can stand, and where agents' own files can: each list with the nearest to the project last.
    let (mut config_in, mut agents_in) = (vec![config.to_path_buf()], vec![config.to_path_buf()]);
    if let Some(project) = project {
        let mut up = Vec::new();
        let mut rooted = false;
        for dir in project.ancestors().take(12) {
            up.push(dir.to_path_buf());
            if dir.join(".git").exists() { rooted = true; break; }
        }
        if !rooted { up.truncate(1); }
        for dir in up.into_iter().rev() {
            config_in.push(dir.clone());
            config_in.push(dir.join(".opencode"));
            agents_in.push(dir.join(".opencode"));
        }
    }
    let configs: Vec<Value> = config_in.iter()
        .filter_map(|dir| OPENCODE_CONFIGS.iter().find_map(|name| read(&dir.join(name)).and_then(|text| jsonc(&text))))
        .collect();
    let agent_text = |name: &str| agents_in.iter().rev()
        .find_map(|dir| OPENCODE_AGENTS.iter().find_map(|sub| read(&dir.join(sub).join(format!("{name}.md")))));
    opencode_defaults(saved.as_ref(), &configs, &agent_text)
}

fn opencode_state(saved: &Value) -> Defaults {
    let mut found = Defaults::default();
    if let Some(recent) = saved["recent"].as_array().and_then(|list| list.first()) {
        if let (Some(provider), Some(model)) = (word_of(&recent["providerID"]), word_of(&recent["modelID"])) {
            found.model = Some(format!("{provider}/{model}"));
        }
    }
    if let Some(variants) = saved["variant"].as_object() {
        for (id, variant) in variants.iter().take(MAX_MODELS) {
            if let (Some(id), Some(variant)) = (word(id), word_of(variant)) {
                found.efforts.insert(id, json!(variant));
            }
        }
    }
    found
}

fn defaults_at(cli: &str, claude_config: &Path, codex_home: &Path, state: &Path, opencode_config: &Path, project: Option<&Path>) -> Defaults {
    match cli {
        "claude" => claude(claude_config, project),
        "codex" => codex(codex_home, None),
        "opencode" => opencode(state, opencode_config, project),
        _ => Defaults::default(),
    }
}

fn said(cli: &str, cwd: &str, found: Defaults) -> Value {
    json!({ "cli": cli, "cwd": cwd, "model": found.model, "picked": found.picked, "effort": found.effort, "efforts": found.efforts })
}

/// `scope` is the account scope the agent was started in (a tile's, or a chat's): an agent on an account of its
/// own keeps its settings in that account's folder, and that is the folder read. `profile` is the Codex profile
/// that agent was started on, when its command line named one.
pub fn answer(cli: &str, cwd: &str, scope: &str, profile: &str) -> Value {
    let home = home();
    let account = crate::accounts::folder_for(cli, Some(scope.trim()).filter(|s| !s.is_empty()));
    let own = |cli_is: &str, env: &str, fallback: PathBuf| match &account {
        Some(folder) if cli == cli_is => folder.clone(),
        _ => env_dir(env).unwrap_or(fallback),
    };
    let claude_config = own("claude", "CLAUDE_CONFIG_DIR", home.join(".claude"));
    let codex_home = own("codex", "CODEX_HOME", home.join(".codex"));
    let state = env_dir("XDG_STATE_HOME").unwrap_or_else(|| home.join(".local").join("state"));
    let opencode_config = env_dir("OPENCODE_CONFIG_DIR")
        .unwrap_or_else(|| env_dir("XDG_CONFIG_HOME").unwrap_or_else(|| home.join(".config")).join("opencode"));
    if let Some(profile) = profile_name(profile).filter(|_| cli == "codex") {
        return said(cli, cwd, codex(&codex_home, Some(&profile)));
    }
    said(cli, cwd, defaults_at(cli, &claude_config, &codex_home, &state, &opencode_config, project_dir(cwd).as_deref()))
}

/// The files in which a CLI keeps the same settings on another computer, from its home folder. A project's own
/// files are not among them: only what the person saved for the CLI itself is read there.
pub fn files_there(cli: &str) -> &'static [&'static str] {
    match cli {
        "claude" => &[".claude/settings.json"],
        "codex" => &[".codex/config.toml"],
        "opencode" => &[".local/state/opencode/model.json", ".config/opencode/opencode.jsonc", ".config/opencode/opencode.json"],
        _ => &[],
    }
}

fn opencode_configs_there(texts: &[Option<String>]) -> Vec<Value> {
    texts.iter().skip(1).find_map(|text| text.as_deref().and_then(jsonc)).into_iter().collect()
}

/// The files that may hold the agent OpenCode starts on there, when its config names one: read after the others.
pub fn agent_files_there(cli: &str, texts: &[Option<String>]) -> Vec<String> {
    if cli != "opencode" {
        return Vec::new();
    }
    let configs = opencode_configs_there(texts);
    let Some(agent) = configs.first().and_then(|doc| doc["default_agent"].as_str()).and_then(agent_name) else { return Vec::new() };
    OPENCODE_AGENTS.iter().map(|sub| format!(".config/opencode/{sub}/{agent}.md")).collect()
}

/// The file of the Codex profile an agent was started on there, read right after `files_there`.
pub fn profile_file_there(cli: &str, profile: &str) -> Option<String> {
    profile_name(profile).filter(|_| cli == "codex").map(|name| format!(".codex/{name}.config.toml"))
}

/// The defaults in the texts of `files_there`, in that order, read on another computer; `agent` is the text of
/// the agent's own file when there is one. A file that is not there is a CLI that has saved nothing in it yet.
/// With a Codex `profile` the text after those is that of `profile_file_there`.
pub fn answer_from(cli: &str, texts: &[Option<String>], agent: Option<&str>, profile: &str) -> Value {
    let first = texts.first().and_then(|text| text.as_deref());
    let json = || first.and_then(|t| serde_json::from_str::<Value>(t.trim_start_matches('\u{feff}')).ok());
    let named = profile_file_there(cli, profile).and_then(|_| profile_name(profile));
    let layer = named.as_ref().and_then(|_| texts.get(files_there(cli).len())).and_then(|text| text.as_deref());
    let found = match cli {
        "claude" => json().map(|settings| { let mut found = Defaults::default(); claude_settings(&mut found, &settings); found }).unwrap_or_default(),
        "codex" if first.is_some() || layer.is_some() => codex_config(first.unwrap_or(""), named.as_deref(), layer),
        "opencode" => opencode_defaults(json().as_ref(), &opencode_configs_there(texts), &|_| agent.map(str::to_string)),
        _ => Defaults::default(),
    };
    said(cli, "", found)
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Scratch(PathBuf);
    impl Scratch {
        fn new(name: &str) -> Scratch {
            let dir = std::env::temp_dir().join(format!("spale-clidefaults-{name}-{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&dir);
            std::fs::create_dir_all(&dir).unwrap();
            Scratch(dir)
        }
        fn write(&self, rel: &str, text: &str) {
            let path = self.0.join(rel);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, text).unwrap();
        }
    }
    impl Drop for Scratch {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn claude_reads_its_model_and_the_effort_saved_for_each_model_with_the_project_winning() {
        let s = Scratch::new("claude");
        s.write("config/settings.json", r#"{"model":"fable","effortLevel":"medium","theme":"dark","modelSettings":{"claude-fable-5-2":{"effortLevel":"xhigh"},"claude-opus-5-5":{"effortLevel":"high","other":1},"bad id":{"effortLevel":"low"}}}"#);
        let found = claude(&s.0.join("config"), None);
        assert_eq!(found.model.as_deref(), Some("fable"));
        assert_eq!(found.effort.as_deref(), Some("medium"));
        assert_eq!(Value::Object(found.efforts), json!({"claude-fable-5-2":"xhigh","claude-opus-5-5":"high"}));

        s.write("project/.claude/settings.json", r#"{"model":"opus"}"#);
        s.write("project/.claude/settings.local.json", r#"{"modelSettings":{"claude-opus-5-5":{"effortLevel":"max"}}}"#);
        let found = claude(&s.0.join("config"), Some(&s.0.join("project")));
        assert_eq!(found.model.as_deref(), Some("opus"));
        assert_eq!(found.efforts["claude-opus-5-5"], "max");
        assert_eq!(found.efforts["claude-fable-5-2"], "xhigh", "what the project does not say stays as the user saved it");
    }

    #[test]
    fn a_missing_or_broken_file_gives_nothing_and_never_an_error() {
        let s = Scratch::new("broken");
        assert_eq!(claude(&s.0.join("nowhere"), None), Defaults::default());
        s.write("config/settings.json", "{ not json");
        assert_eq!(claude(&s.0.join("config"), None), Defaults::default());
        s.write("config/settings.json", r#"{"model":"a model with spaces","effortLevel":42}"#);
        assert_eq!(claude(&s.0.join("config"), None), Defaults::default(), "a value that is not one plain word is not passed on");
        assert_eq!(codex(&s.0.join("nowhere"), None), Defaults::default());
        assert_eq!(opencode(&s.0.join("nowhere"), &s.0.join("nowhere"), None), Defaults::default());
    }

    #[test]
    fn codex_reads_the_top_of_its_config_only() {
        let s = Scratch::new("codex");
        s.write("config.toml", "# codex\nmodel = \"gpt-6-astra\"\nmodel_reasoning_effort = \"medium\" # mine\n\n[profiles.fast]\nmodel = \"gpt-5.5\"\nmodel_reasoning_effort = \"low\"\n");
        let found = codex(&s.0, None);
        assert_eq!((found.model.as_deref(), found.effort.as_deref()), (Some("gpt-6-astra"), Some("medium")));
    }

    #[test]
    fn codex_on_a_profile_reads_what_that_profile_has_saved() {
        let top = "model = \"gpt-6-astra\"\nmodel_reasoning_effort = \"medium\"\n";
        let profiles = "\n[profiles.fast]\nmodel = \"gpt-5.5\"\nmodel_reasoning_effort = \"low\"\n\n[profiles.deep]\nmodel_reasoning_effort = \"xhigh\"\n";
        let on = |name: &str| codex_config(&format!("profile = \"{name}\"\n{top}{profiles}"), None, None);
        let both = |found: Defaults| (found.model, found.effort);
        assert_eq!(both(on("fast")), (Some("gpt-5.5".into()), Some("low".into())));
        // A profile that sets only one of the two leaves the other to the top of the file.
        assert_eq!(both(on("deep")), (Some("gpt-6-astra".into()), Some("xhigh".into())));
        // One that is named and not there, and a file that does not parse, fall back to the top.
        assert_eq!(both(on("missing")), (Some("gpt-6-astra".into()), Some("medium".into())));
        let broken = format!("profile = \"fast\"\n{top}[profiles.fast\nmodel = 3\n");
        assert_eq!(both(codex_config(&broken, None, None)), (Some("gpt-6-astra".into()), Some("medium".into())));
        // With no profile in use the profiles are not read at all.
        assert_eq!(both(codex_config(&format!("{top}{profiles}"), None, None)), (Some("gpt-6-astra".into()), Some("medium".into())));
    }

    #[test]
    fn codex_started_on_a_profile_reads_that_profiles_own_file() {
        let s = Scratch::new("codex-started");
        s.write("config.toml", "profile = \"fast\"\nmodel = \"gpt-6-astra\"\nmodel_reasoning_effort = \"medium\"\n\n[profiles.fast]\nmodel = \"gpt-5.5\"\n\n[profiles.old]\nmodel = \"gpt-5\"\nmodel_reasoning_effort = \"low\"\n");
        s.write("work.config.toml", "# work\nmodel = \"gpt-6.2-codex\"\nmodel_reasoning_effort = \"xhigh\"\n");
        s.write("half.config.toml", "model_reasoning_effort = \"high\"\n\n[features]\nmodel = \"not-this-one\"\n");
        let both = |found: Defaults| (found.model, found.effort);
        // The profile named on the command line is the one read, not the one config.toml names as in use.
        assert_eq!(both(codex(&s.0, Some("work"))), (Some("gpt-6.2-codex".into()), Some("xhigh".into())));
        // What its file does not say stays as the top of config.toml has it.
        assert_eq!(both(codex(&s.0, Some("half"))), (Some("gpt-6-astra".into()), Some("high".into())));
        // An older Codex keeps a profile as a table of config.toml.
        assert_eq!(both(codex(&s.0, Some("old"))), (Some("gpt-5".into()), Some("low".into())));
        // A profile with nothing saved anywhere leaves the top of the file.
        assert_eq!(both(codex(&s.0, Some("nothing"))), (Some("gpt-6-astra".into()), Some("medium".into())));
        // Started with no profile named, it is on the one config.toml names.
        assert_eq!(both(codex(&s.0, None)), (Some("gpt-5.5".into()), Some("medium".into())));

        // A profile's file alone is enough.
        let alone = Scratch::new("codex-profile-alone");
        alone.write("work.config.toml", "model = \"gpt-6.2-codex\"\n");
        assert_eq!(codex(&alone.0, Some("work")).model.as_deref(), Some("gpt-6.2-codex"));

        // A name is one plain word: it is never a way out of Codex's folder.
        for bad in ["", "..", "../other", "a/b", "a\\b", ".hidden", "-p", "two words", &"x".repeat(65)] {
            assert_eq!(profile_name(bad), None, "{bad}");
            assert_eq!(profile_file_there("codex", bad), None, "{bad}");
        }
        assert_eq!(profile_file_there("codex", "work").as_deref(), Some(".codex/work.config.toml"));
        assert_eq!(profile_file_there("claude", "work"), None);

        // The same on another computer: its file's text comes right after config.toml's.
        let top = "model = \"gpt-6-astra\"\nmodel_reasoning_effort = \"medium\"\n";
        let there = vec![Some(top.to_string()), Some("model = \"gpt-6.2-codex\"\n".to_string())];
        let read = answer_from("codex", &there, None, "work");
        assert_eq!((read["model"].as_str(), read["effort"].as_str()), (Some("gpt-6.2-codex"), Some("medium")));
        assert_eq!(answer_from("codex", &there, None, "")["model"], "gpt-6-astra", "with no profile named that text is not read");
        assert_eq!(answer_from("codex", &[None, Some("model = \"gpt-6.2-codex\"\n".to_string())], None, "work")["model"], "gpt-6.2-codex");
        assert_eq!(answer_from("codex", &[Some(top.to_string()), None], None, "work")["model"], "gpt-6-astra");
    }

    #[test]
    fn opencode_reads_the_last_model_and_each_models_variant() {
        let s = Scratch::new("opencode");
        s.write("opencode/model.json", r#"{"recent":[{"providerID":"openai","modelID":"gpt-6.2"},{"providerID":"x","modelID":"y"}],"favorite":[],"variant":{"openai/gpt-6.2":"high","x/y":"max"}}"#);
        let found = opencode(&s.0, &s.0.join("config"), None);
        assert_eq!(found.model.as_deref(), Some("openai/gpt-6.2"));
        assert_eq!(found.picked, found.model);
        assert_eq!(Value::Object(found.efforts), json!({"openai/gpt-6.2":"high","x/y":"max"}));
        assert_eq!(found.effort, None);
    }

    #[test]
    fn opencode_starts_on_its_agents_model_then_its_configs_and_only_then_the_last_picked() {
        let s = Scratch::new("opencode-config");
        s.write("opencode/model.json", r#"{"recent":[{"providerID":"openai","modelID":"gpt-6.2"}],"variant":{"kimi/k3":"max"}}"#);
        let (state, config) = (s.0.clone(), s.0.join("config"));
        // As OpenCode writes it on Windows: a byte order mark, a comment and a trailing comma.
        s.write("config/opencode.json", "\u{feff}{\n  // mine\n  \"model\": \"kimi/k3\",\n}");
        let found = opencode(&state, &config, None);
        assert_eq!(found.model.as_deref(), Some("kimi/k3"), "the config's model comes before the one last picked");
        assert_eq!(found.picked.as_deref(), Some("openai/gpt-6.2"), "and the one last picked is still told, for a conversation just switched to it");
        assert_eq!(found.efforts["kimi/k3"], "max", "with the variant picked for it in the terminal");

        s.write("config/opencode.json", r#"{"model":{"providerID":"kimi","model":"k3","variant":"low"},"default_agent":"operator"}"#);
        assert_eq!(opencode(&state, &config, None).efforts["kimi/k3"], "max", "a variant picked in the terminal wins over the config's");
        s.write("opencode/model.json", r#"{"recent":[]}"#);
        let found = opencode(&state, &config, None);
        assert_eq!((found.model.as_deref(), found.efforts["kimi/k3"].as_str()), (Some("kimi/k3"), Some("low")));

        s.write("config/agents/operator.md", "---\ndescription: Runs things\nmodel: \"openai/gpt-6.2-astra\"\n---\nmodel: not/this\n");
        assert_eq!(opencode(&state, &config, None).model.as_deref(), Some("openai/gpt-6.2-astra"), "the agent it starts on has a model of its own");
        s.write("config/agents/build.md", "---\nmodel: other/agent\n---\n");
        assert_eq!(opencode(&state, &config, None).model.as_deref(), Some("openai/gpt-6.2-astra"), "another agent's model is not it");

        s.write("repo/.git/HEAD", "ref");
        s.write("repo/opencode.jsonc", r#"{"agent":{"operator":{"model":"repo/agent-model"}}}"#);
        s.write("repo/app/.opencode/opencode.json", r#"{"default_agent":"build","model":"repo/app-model"}"#);
        s.write("repo/app/agents/build.md", "---\nmodel: not/opencodes\n---\n");
        std::fs::create_dir_all(s.0.join("repo/app/src")).unwrap();
        assert_eq!(opencode(&state, &config, Some(&s.0.join("repo"))).model.as_deref(), Some("repo/agent-model"), "the project's config says the agent's model");
        assert_eq!(opencode(&state, &config, Some(&s.0.join("repo/app/src"))).model.as_deref(), Some("other/agent"),
            "nearer the project a config names another agent, whose own file has its model; a folder called agents in a project is not OpenCode's");
        s.write("repo/app/.opencode/agent/build.md", "---\nmodel: repo/build-agent\n---\n");
        assert_eq!(opencode(&state, &config, Some(&s.0.join("repo/app/src"))).model.as_deref(), Some("repo/build-agent"));
        s.write("loose/opencode.json", r#"{"model":"loose/model"}"#);
        std::fs::create_dir_all(s.0.join("loose/deep")).unwrap();
        // Only where this scratch folder is not itself inside some repository can the next line be told.
        if !s.0.ancestors().any(|dir| dir.join(".git").exists()) {
            assert_eq!(opencode(&state, &config, Some(&s.0.join("loose/deep"))).model.as_deref(), Some("openai/gpt-6.2-astra"), "outside a repository only the folder itself is looked in");
        }
        assert_eq!(opencode(&state, &config, Some(&s.0.join("loose"))).model.as_deref(), Some("openai/gpt-6.2-astra"), "the agent's model still comes before a project's `model`");

        for bad in [r#"{"model":"no-provider"}"#, r#"{"model":"/x"}"#, r#"{"model":42,"default_agent":"../../etc"}"#, "[1]"] {
            s.write("config2/opencode.json", bad);
            assert_eq!(opencode(&s.0.join("nowhere"), &s.0.join("config2"), None), Defaults::default(), "{bad}");
        }
    }

    #[test]
    fn the_same_files_read_on_another_computer_say_the_same() {
        let one = |text: &str| vec![Some(text.to_string())];
        let claude = answer_from("claude", &one(r#"{"model":"opus","modelSettings":{"claude-opus-5-5":{"effortLevel":"high"}}}"#), None, "");
        assert_eq!((claude["model"].as_str(), claude["efforts"]["claude-opus-5-5"].as_str()), (Some("opus"), Some("high")));
        let codex = answer_from("codex", &one("model = \"gpt-6-astra\"\nmodel_reasoning_effort = \"low\"\n"), None, "");
        assert_eq!((codex["model"].as_str(), codex["effort"].as_str()), (Some("gpt-6-astra"), Some("low")));
        let state = r#"{"recent":[{"providerID":"openai","modelID":"gpt-6.2"}],"variant":{"openai/gpt-6.2":"max"}}"#;
        let opencode = answer_from("opencode", &one(state), None, "");
        assert_eq!((opencode["model"].as_str(), opencode["efforts"]["openai/gpt-6.2"].as_str()), (Some("openai/gpt-6.2"), Some("max")));

        let texts = vec![Some(state.to_string()), None, Some(r#"{"model":"kimi/k3","default_agent":"operator"}"#.to_string())];
        assert_eq!(answer_from("opencode", &texts, None, "")["model"], "kimi/k3", "its config there comes before the model last picked");
        assert_eq!(agent_files_there("opencode", &texts), vec![".config/opencode/agents/operator.md", ".config/opencode/agent/operator.md"]);
        assert_eq!(answer_from("opencode", &texts, Some("---\nmodel: openai/gpt-6.2\n---\n"), "")["model"], "openai/gpt-6.2", "and its agent's own file before both");
        assert!(agent_files_there("opencode", &one(state)).is_empty() && agent_files_there("claude", &texts).is_empty());
        let named_oddly = vec![None, Some(r#"{"default_agent":"../../.ssh/id_ed25519"}"#.to_string())];
        assert!(agent_files_there("opencode", &named_oddly).is_empty(), "a name that is not an agent's is not turned into a path");

        for cli in ["claude", "codex", "opencode"] {
            assert!(!files_there(cli).is_empty() && files_there(cli).iter().all(|file| !file.starts_with('/') && !file.contains('\\') && !file.contains("..")), "{cli}: from the home folder");
            assert_eq!(answer_from(cli, &[None, None, None], None, "")["model"], Value::Null, "{cli}: nothing saved yet");
            assert_eq!(answer_from(cli, &one("not a settings file"), None, "")["effort"], Value::Null, "{cli}: a file that cannot be read");
        }
        assert!(files_there("gemini").is_empty());
    }

    #[test]
    fn an_unknown_cli_has_no_defaults() {
        let s = Scratch::new("other");
        assert_eq!(defaults_at("gemini", &s.0, &s.0, &s.0, &s.0, None), Defaults::default());
    }
}
