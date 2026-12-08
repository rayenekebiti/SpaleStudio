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
        let Some(settings) = read_json(&file) else { continue };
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

/// Codex: `model` and `model_reasoning_effort` at the top of `config.toml`.
fn codex(codex_home: &Path) -> Defaults {
    let Some(text) = read(&codex_home.join("config.toml")) else { return Defaults::default() };
    Defaults { model: toml_string(&text, "model"), effort: toml_string(&text, "model_reasoning_effort"), efforts: Map::new() }
}

/// OpenCode: the model its terminal was last on and the variant chosen for each model, as its own state file keeps them.
fn opencode(state: &Path) -> Defaults {
    let Some(saved) = read_json(&state.join("opencode").join("model.json")) else { return Defaults::default() };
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

fn defaults_at(cli: &str, claude_config: &Path, codex_home: &Path, state: &Path, project: Option<&Path>) -> Defaults {
    match cli {
        "claude" => claude(claude_config, project),
        "codex" => codex(codex_home),
        "opencode" => opencode(state),
        _ => Defaults::default(),
    }
}

pub fn answer(cli: &str, cwd: &str) -> Value {
    let home = home();
    let claude_config = env_dir("CLAUDE_CONFIG_DIR").unwrap_or_else(|| home.join(".claude"));
    let codex_home = env_dir("CODEX_HOME").unwrap_or_else(|| home.join(".codex"));
    let state = env_dir("XDG_STATE_HOME").unwrap_or_else(|| home.join(".local").join("state"));
    let found = defaults_at(cli, &claude_config, &codex_home, &state, project_dir(cwd).as_deref());
    json!({ "cli": cli, "cwd": cwd, "model": found.model, "effort": found.effort, "efforts": found.efforts })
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
        assert_eq!(codex(&s.0.join("nowhere")), Defaults::default());
        assert_eq!(opencode(&s.0.join("nowhere")), Defaults::default());
    }

    #[test]
    fn codex_reads_the_top_of_its_config_only() {
        let s = Scratch::new("codex");
        s.write("config.toml", "# codex\nmodel = \"gpt-6-astra\"\nmodel_reasoning_effort = \"medium\" # mine\n\n[profiles.fast]\nmodel = \"gpt-5.5\"\nmodel_reasoning_effort = \"low\"\n");
        let found = codex(&s.0);
        assert_eq!((found.model.as_deref(), found.effort.as_deref()), (Some("gpt-6-astra"), Some("medium")));
    }

    #[test]
    fn opencode_reads_the_last_model_and_each_models_variant() {
        let s = Scratch::new("opencode");
        s.write("opencode/model.json", r#"{"recent":[{"providerID":"openai","modelID":"gpt-6.2"},{"providerID":"x","modelID":"y"}],"favorite":[],"variant":{"openai/gpt-6.2":"high","x/y":"max"}}"#);
        let found = opencode(&s.0);
        assert_eq!(found.model.as_deref(), Some("openai/gpt-6.2"));
        assert_eq!(Value::Object(found.efforts), json!({"openai/gpt-6.2":"high","x/y":"max"}));
        assert_eq!(found.effort, None);
    }

    #[test]
    fn an_unknown_cli_has_no_defaults() {
        let s = Scratch::new("other");
        assert_eq!(defaults_at("gemini", &s.0, &s.0, &s.0, None), Defaults::default());
    }
}
