use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::io::Read;
use std::path::{Path, PathBuf};
use crate::resource_policy::ProviderCost;

pub const MAX_PROFILES: usize = 128;
const MAX_CONFIG_BYTES: u64 = 2 * 1024 * 1024;
const MAX_TOTAL_BYTES: u64 = 8 * 1024 * 1024;

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct ContextInput {
    pub executable: Option<String>,
    pub args: Vec<String>,
    pub cwd: Option<String>,
    pub version: Option<String>,
    pub variant: Option<String>,
    pub config_files: Vec<String>,
    pub config_json_pointers: std::collections::BTreeMap<String, Vec<String>>,
}
impl ContextInput {
    pub fn validate(&self) -> bool {
        self.executable.as_ref().is_none_or(|s| s.len() <= 4096)
            && self.cwd.as_ref().is_none_or(|s| s.len() <= 4096)
            && self.version.as_ref().is_none_or(|s| s.len() <= 256)
            && self.variant.as_ref().is_none_or(|s| s.len() <= 16384)
            && self.args.len() <= 64 && self.args.iter().all(|s| s.len() <= 8192)
            && self.config_files.len() <= 32 && self.config_files.iter().all(|s| s.len() <= 4096)
            && self.args.iter().chain(self.config_files.iter()).map(|s| s.len()).sum::<usize>() <= 65536
            && self.config_json_pointers.len() <= 32
            && self.config_json_pointers.iter().all(|(path,pointers)| path.len() <= 4096 && pointers.len() <= 32
                && pointers.iter().all(|p| p.len() <= 8192))
            && self.config_json_pointers.values().flatten().map(|p| p.len()).sum::<usize>() <= 32768
    }
}


#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct Adapter {
    resource_config_files: Vec<String>,
    resource_config_json_pointers: std::collections::BTreeMap<String, Vec<String>>,
}

pub fn adapter_context(provider: &str, executable: &Path, args: &[String], cwd: &Path, variant: &str) -> ContextInput {
    static ADAPTERS: std::sync::OnceLock<std::collections::BTreeMap<String, Adapter>> = std::sync::OnceLock::new();
    let adapters = ADAPTERS.get_or_init(|| serde_json::from_str(
        include_str!("../../src/shared/provider-resource-adapters.json")
    ).expect("bundled provider resource adapters must be valid"));
    let adapter = adapters.get(provider).cloned().unwrap_or_default();
    let cwd = cwd.to_string_lossy().into_owned();
    let escape = |path: &str| path.replace('~', "~0").replace('/', "~1");
    let mut paths = vec![escape(&cwd), escape(&cwd.replace('\\', "/"))];
    paths.sort(); paths.dedup();
    let config_json_pointers = adapter.resource_config_json_pointers.into_iter().map(|(file,pointers)| {
        let mut expanded = Vec::new();
        for pointer in pointers {
            if pointer.contains("{cwd}") {
                expanded.extend(paths.iter().map(|path| pointer.replace("{cwd}",path)));
            } else { expanded.push(pointer); }
        }
        expanded.sort(); expanded.dedup(); (file,expanded)
    }).collect();
    ContextInput {
        executable: Some(executable.to_string_lossy().into_owned()), args: args.to_vec(),
        cwd: Some(cwd), variant: Some(variant.to_owned()),
        config_files: adapter.resource_config_files, config_json_pointers,
        ..Default::default()
    }
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Profile {
    pub provider: String,
    pub context_id: String,
    pub verified: bool,
    pub cost: ProviderCost,
    pub startup_peak_bytes: u64,
    pub average_process_count: f64,
    pub peak_process_count: u32,
    pub cpu_percent: Option<f64>,
    pub read_bytes: u64,
    pub write_bytes: u64,
}

fn add(hash: &mut Sha256, bytes: &[u8]) {
    hash.update((bytes.len() as u64).to_le_bytes());
    hash.update(bytes);
}
fn expanded(raw: &str, cwd: Option<&str>) -> PathBuf {
    if let Some(rest) = raw.strip_prefix("~/").or_else(|| raw.strip_prefix("~\\")) {
        let home = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME"));
        return home.map(PathBuf::from).unwrap_or_default().join(rest);
    }
    let path = PathBuf::from(raw);
    if path.is_absolute() { path } else { Path::new(cwd.unwrap_or(".")).join(path) }
}
fn stamp(hash: &mut Sha256, path: &Path) -> bool {
    let canonical = dunce::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    add(hash, canonical.to_string_lossy().as_bytes());
    match std::fs::metadata(path) {
        Ok(m) if m.is_file() => {
            hash.update(m.len().to_le_bytes());
            let modified = m.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok());
            hash.update(modified.map(|d| d.as_nanos()).unwrap_or(0).to_le_bytes());
            true
        }
        _ => { add(hash, b"missing-or-unreadable"); false }
    }
}

fn indirect_launch(path: &Path) -> bool {
    let stem = path.file_stem().unwrap_or_default().to_string_lossy().to_ascii_lowercase();
    if matches!(stem.as_str(), "cmd" | "powershell" | "pwsh" | "node" | "nodejs" | "bun" | "deno"
        | "python" | "python3" | "pythonw" | "uv" | "uvx" | "npm" | "npx" | "sh" | "bash" | "zsh" | "fish" | "wsl") {
        return true;
    }
    let ext = path.extension().unwrap_or_default().to_string_lossy().to_ascii_lowercase();
    if matches!(ext.as_str(), "cmd" | "bat" | "ps1" | "sh" | "js" | "mjs" | "cjs" | "py" | "pyw") {
        return true;
    }
    let mut prefix = [0;2];
    std::fs::File::open(path).and_then(|mut file| file.read_exact(&mut prefix)).is_ok() && prefix == *b"#!"
}

fn stamp_owner_package(hash: &mut Sha256, path: &Path) {
    for parent in path.ancestors().skip(1).take(6) {
        let package = parent.join("package.json");
        if package.is_file() { stamp(hash,&package); break; }
    }
}

fn selected_config(doc: &serde_json::Value, pointer: &str) -> serde_json::Value {
    fn descend(value: &serde_json::Value, segments: &[&str]) -> serde_json::Value {
        let Some((segment, rest)) = segments.split_first() else { return value.clone(); };
        if *segment == "*" {
            return match value {
                serde_json::Value::Object(fields) => serde_json::Value::Object(fields.iter()
                    .map(|(key,item)| (key.clone(),descend(item,rest))).collect()),
                serde_json::Value::Array(items) => serde_json::Value::Array(items.iter().map(|item|descend(item,rest)).collect()),
                _ => serde_json::Value::Null,
            };
        }
        let key=segment.replace("~1","/").replace("~0","~");
        let child=match value {
            serde_json::Value::Object(fields)=>fields.get(&key),
            serde_json::Value::Array(items)=>key.parse::<usize>().ok().and_then(|i|items.get(i)),
            _=>None,
        };
        child.map(|v|descend(v,rest)).unwrap_or(serde_json::Value::Null)
    }
    if pointer.is_empty() { return doc.clone(); }
    let Some(path)=pointer.strip_prefix('/') else { return serde_json::Value::Null; };
    descend(doc,&path.split('/').collect::<Vec<_>>())
}

pub fn fingerprint(provider: &str, input: Option<&ContextInput>) -> (String, bool) {
    let mut hash = Sha256::new();
    add(&mut hash, b"spale-resource-context-v3");
    add(&mut hash, provider.to_ascii_lowercase().as_bytes());
    let mut verified = false;
    if let Some(input) = input.filter(|i| i.validate()) {
        if let Some(file) = &input.executable {
            let path = expanded(file, input.cwd.as_deref());
            verified = stamp(&mut hash, &path);
            stamp_owner_package(&mut hash,&path);
            if indirect_launch(&path) { verified=false; }
        }
        add(&mut hash, input.version.as_deref().unwrap_or("").as_bytes());
        add(&mut hash, input.variant.as_deref().unwrap_or("").as_bytes());
        for arg in &input.args {
            add(&mut hash, arg.as_bytes());
            let path = expanded(arg, input.cwd.as_deref());
            if path.is_file() {
                stamp(&mut hash, &path);
                stamp_owner_package(&mut hash,&path);
                if indirect_launch(&path) { verified=false; }
            }
        }
        let mut paths: Vec<_> = input.config_files.iter().map(|p| (expanded(p, input.cwd.as_deref()),p)).collect();
        paths.sort(); paths.dedup();
        let mut remaining = MAX_TOTAL_BYTES;
        for (path, raw_path) in paths {
            let canonical = dunce::canonicalize(&path).unwrap_or_else(|_| path.clone());
            add(&mut hash, canonical.to_string_lossy().as_bytes());
            let metadata = match std::fs::metadata(&path) {
                Ok(m) if m.is_file() => m,
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => { add(&mut hash,b"absent"); continue; }
                _ => { add(&mut hash,b"unreadable"); verified=false; continue; }
            };
            let limit=metadata.len();
            if limit > MAX_CONFIG_BYTES || limit > remaining {
                add(&mut hash,b"oversized"); stamp(&mut hash,&path); verified=false; continue;
            }
            remaining -= limit;
            match std::fs::File::open(&path) {
                Ok(file) => {
                    let mut reader=file.take(MAX_CONFIG_BYTES+1);
                    if let Some(pointers)=input.config_json_pointers.get(raw_path) {
                        let mut bytes=Vec::with_capacity(limit as usize);
                        if reader.read_to_end(&mut bytes).is_err() || bytes.len() as u64 != limit {
                            verified=false; add(&mut hash,b"changed-during-read"); continue;
                        }
                        if let Ok(doc)=serde_json::from_slice::<serde_json::Value>(&bytes) {
                            let mut selectors=pointers.clone();selectors.sort();selectors.dedup();
                            for pointer in selectors {
                                add(&mut hash,pointer.as_bytes());
                                let value=selected_config(&doc,&pointer);
                                add(&mut hash,&serde_json::to_vec(&value).unwrap_or_default());
                            }
                        } else { verified=false; add(&mut hash,b"invalid-json"); add(&mut hash,&bytes); }
                    } else {
                        add(&mut hash,b"whole-config");
                        let mut buffer=[0u8;16384];let mut read=0u64;
                        loop { match reader.read(&mut buffer) {
                            Ok(0)=>break,
                            Ok(n)=>{read+=n as u64;hash.update(&buffer[..n]);}
                            Err(_)=>{verified=false;break;}
                        }}
                        if read!=limit {verified=false;}
                    }
                }
                Err(_)=>{verified=false;add(&mut hash,b"read-failed");}
            }
        }
    } else { add(&mut hash, b"unresolved"); }
    (hash.finalize().iter().map(|b| format!("{b:02x}")).collect(), verified)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn native_background_context_uses_shared_adapter_and_exact_working_directory() {
        let dir = std::env::temp_dir().join(format!("spale-native-profile-{}", crate::core::new_uuid()));
        std::fs::create_dir_all(&dir).unwrap();
        let cli = dir.join("claude.exe");
        std::fs::write(&cli,b"native provider fixture").unwrap();
        let mut input = crate::agent::claude_resource_context(
            &cli, &["-p".into(),"--model".into(),"test-model".into()], &dir, "native-assistant");
        assert_eq!(input.executable.as_deref(),cli.to_str());
        assert_eq!(input.cwd.as_deref(),dir.to_str());
        assert!(input.config_files.contains(&".mcp.json".to_owned()));
        assert!(input.config_files.contains(&"~/.claude/settings.json".to_owned()));
        let selectors = &input.config_json_pointers["~/.claude.json"];
        let cwd_pointer = dir.to_string_lossy().replace('\\',"/").replace('~',"~0").replace('/',"~1");
        assert!(selectors.contains(&format!("/projects/{cwd_pointer}/mcpServers")));
        input.config_files.retain(|path| !path.starts_with("~/"));
        input.config_json_pointers.clear();
        let first = fingerprint("claude",Some(&input)); assert!(first.1);
        let config = dir.join(".mcp.json");
        std::fs::write(&config,b"{\"mcpServers\":{\"fixture\":{}}}").unwrap();
        assert_ne!(first.0,fingerprint("claude",Some(&input)).0);
        let configured = fingerprint("claude",Some(&input));
        input.variant=Some("native-memory-distill".into());
        assert_ne!(configured.0,fingerprint("claude",Some(&input)).0);
        std::fs::remove_file(config).unwrap(); std::fs::remove_file(cli).unwrap();
        std::fs::remove_dir(dir).unwrap();
    }

    #[test]
    fn interpreter_and_shell_wrappers_cannot_claim_verified_provider_identity() {
        let dir = std::env::temp_dir().join(format!("spale-wrapper-profile-{}", crate::core::new_uuid()));
        std::fs::create_dir_all(&dir).unwrap();
        for name in ["cmd.exe","node.exe","python.exe","provider.cmd","provider.ps1","provider.js","provider"] {
            let file = dir.join(name);
            std::fs::write(&file,if name=="provider" { b"#!/bin/sh\nprovider" as &[u8] } else { b"fixture" }).unwrap();
            let input = ContextInput { executable:Some(file.to_string_lossy().into()),..Default::default() };
            assert!(!fingerprint("future-provider",Some(&input)).1,"{name} must remain unverified");
            std::fs::remove_file(file).unwrap();
        }
        std::fs::remove_dir(dir).unwrap();
    }

    #[test]
    fn explicitly_resolved_package_entrypoint_changes_identity_without_changing_wrapper() {
        let dir = std::env::temp_dir().join(format!("spale-package-profile-{}", crate::core::new_uuid()));
        let bin = dir.join("bin"); std::fs::create_dir_all(&bin).unwrap();
        let runtime=dir.join("node.exe"); let script=bin.join("provider.js"); let package=dir.join("package.json");
        std::fs::write(&runtime,b"unchanged runtime").unwrap();
        std::fs::write(&script,b"unchanged script").unwrap();
        std::fs::write(&package,b"{\"version\":\"1.0.0\"}").unwrap();
        let input=ContextInput { executable:Some(runtime.to_string_lossy().into()),args:vec![script.to_string_lossy().into()],..Default::default() };
        let first=fingerprint("future-provider",Some(&input));assert!(!first.1);
        std::fs::write(&package,b"{\"version\":\"2.0.0\",\"newNativeDependency\":true}").unwrap();
        let second=fingerprint("future-provider",Some(&input));assert!(!second.1);assert_ne!(first.0,second.0);
        std::fs::write(&script,b"changed entrypoint selecting another native binary").unwrap();
        assert_ne!(second.0,fingerprint("future-provider",Some(&input)).0);
        for path in [runtime,script,package] { std::fs::remove_file(path).unwrap(); }
        std::fs::remove_dir(bin).unwrap(); std::fs::remove_dir(dir).unwrap();
    }

    #[test]
    fn config_version_wrapper_and_provider_changes_invalidate_history() {
        let dir = std::env::temp_dir().join(format!("spale-profile-{}", crate::core::new_uuid()));
        std::fs::create_dir_all(&dir).unwrap();
        let exe = dir.join("provider.exe"); let config = dir.join("config.json");
        std::fs::write(&exe, b"fake executable").unwrap(); std::fs::write(&config, b"{\"mcp\":1}").unwrap();
        let mut input = ContextInput { executable:Some(exe.to_string_lossy().into()),config_files:vec![config.to_string_lossy().into()],..Default::default() };
        let first = fingerprint("future-cli", Some(&input)); assert!(first.1);
        std::fs::write(&config, b"{\"mcp\":2}").unwrap();
        assert_ne!(first.0, fingerprint("future-cli",Some(&input)).0);
        let second = fingerprint("future-cli",Some(&input)); input.version=Some("2.0".into());
        assert_ne!(second.0,fingerprint("future-cli",Some(&input)).0);
        assert_ne!(fingerprint("a",Some(&input)).0,fingerprint("b",Some(&input)).0);
        let before = fingerprint("future-cli",Some(&input)); std::fs::write(&exe,b"new and larger executable").unwrap();
        assert_ne!(before.0,fingerprint("future-cli",Some(&input)).0);
        std::fs::remove_file(config).unwrap(); std::fs::remove_file(exe).unwrap(); std::fs::remove_dir(dir).unwrap();
    }
    #[test]
    fn unknown_and_oversized_context_are_not_verified() {
        assert!(!fingerprint("unknown",None).1);
        let input=ContextInput {config_files:vec!["x".into();33],..Default::default()};
        assert!(!input.validate()); assert!(!fingerprint("unknown",Some(&input)).1);
    }
    #[test]
    fn adapter_selected_config_ignores_usage_churn_but_tracks_mcp_changes() {
        let dir=std::env::temp_dir().join(format!("spale-profile-{}",crate::core::new_uuid()));
        std::fs::create_dir_all(&dir).unwrap();let exe=dir.join("cli.exe");let file=dir.join("settings.json");
        std::fs::write(&exe,b"fixture").unwrap();
        let key=file.to_string_lossy().to_string();
        let input=ContextInput {executable:Some(exe.to_string_lossy().into()),config_files:vec![key.clone()],
            config_json_pointers:std::collections::BTreeMap::from([(key,vec!["/mcpServers".into(),"/projects/D:~1demo/mcpServers".into()])]),..Default::default()};
        std::fs::write(&file,br#"{"usage":1,"mcpServers":{"tool":"node"},"projects":{"D:/demo":{"mcpServers":{"x":1}}}}"#).unwrap();
        let first=fingerprint("provider",Some(&input));
        std::fs::write(&file,br#"{"usage":123456789,"mcpServers":{"tool":"node"},"projects":{"D:/demo":{"mcpServers":{"x":1}}}}"#).unwrap();
        assert_eq!(first,fingerprint("provider",Some(&input)));
        std::fs::write(&file,br#"{"usage":123456789,"mcpServers":{"tool":"node"},"projects":{"D:/demo":{"mcpServers":{"x":2}}}}"#).unwrap();
        assert_ne!(first.0,fingerprint("provider",Some(&input)).0);
        std::fs::remove_file(file).unwrap();std::fs::remove_file(exe).unwrap();std::fs::remove_dir(dir).unwrap();
    }

    #[test]
    fn wildcard_config_keeps_provider_identity_and_settings_not_timestamps() {
        let a=serde_json::json!({"providers":{"a":{"settings":{"model":"one"},"updatedAt":1}}});
        let b=serde_json::json!({"providers":{"a":{"settings":{"model":"one"},"updatedAt":999}}});
        assert_eq!(selected_config(&a,"/providers/*/settings"),selected_config(&b,"/providers/*/settings"));
        let c=serde_json::json!({"providers":{"a":{"settings":{"model":"two"}}}});
        assert_ne!(selected_config(&a,"/providers/*/settings"),selected_config(&c,"/providers/*/settings"));
        let d=serde_json::json!({"providers":{"b":{"settings":{"model":"one"}}}});
        assert_ne!(selected_config(&a,"/providers/*/settings"),selected_config(&d,"/providers/*/settings"));
    }

}
