use serde_json::{json, Map, Value};
use std::sync::OnceLock;

pub fn profile() -> &'static Value {
    static PROFILE: OnceLock<Value> = OnceLock::new();
    PROFILE.get_or_init(read)
}

pub fn label(raw: &str) -> Option<String> {
    let kept: String = raw.chars().map(|c| if c.is_ascii_alphanumeric() || " ()@.,+_/:-".contains(c) { c } else { ' ' }).collect();
    let folded = kept.split_whitespace().collect::<Vec<_>>().join(" ");
    let clipped: String = folded.chars().take(96).collect();
    let clipped = clipped.trim().to_string();
    (!clipped.is_empty()).then_some(clipped)
}

fn read() -> Value {
    let mut out = Map::new();
    out.insert("arch".into(), json!(native_arch()));
    if let Some(cpu) = cpu_model().as_deref().and_then(label) { out.insert("cpu".into(), json!(cpu)); }
    if let Ok(n) = std::thread::available_parallelism() { out.insert("threads".into(), json!(n.get().min(1024))); }
    if let Some((avx, avx2, avx512)) = cpu_features() {
        out.insert("avx".into(), json!(avx));
        out.insert("avx2".into(), json!(avx2));
        out.insert("avx512".into(), json!(avx512));
    }
    if let Some(mb) = ram_total_mb() { out.insert("ramMb".into(), json!(mb)); }
    if let Some(gpu) = gpu_name().as_deref().and_then(label) { out.insert("gpu".into(), json!(gpu)); }
    let (board, model) = board_and_model();
    if let Some(board) = board { out.insert("board".into(), json!(board)); }
    if let Some(model) = model { out.insert("model".into(), json!(model)); }
    if let Some(region) = region() { out.insert("region".into(), json!(region)); }
    Value::Object(out)
}

fn native_arch() -> &'static str {
    let word = system_environment("PROCESSOR_ARCHITECTURE").unwrap_or_else(|| std::env::var("PROCESSOR_ARCHITEW6432").or_else(|_| std::env::var("PROCESSOR_ARCHITECTURE")).unwrap_or_default());
    match word.to_ascii_uppercase().as_str() {
        "AMD64" => "x64",
        "ARM64" => "arm64",
        "X86" => "x86",
        _ if cfg!(target_arch = "x86_64") && word.is_empty() => "x64",
        _ => "other",
    }
}

#[cfg(windows)]
fn cpu_model() -> Option<String> {
    use crate::registry as reg;
    use windows::Win32::System::Registry::HKEY_LOCAL_MACHINE;
    let key = reg::open(HKEY_LOCAL_MACHINE, r"HARDWARE\DESCRIPTION\System\CentralProcessor\0")?;
    let name = reg::string_value(key, "ProcessorNameString");
    reg::close(key);
    name.filter(|n| !n.trim().is_empty())
}
#[cfg(not(windows))]
fn cpu_model() -> Option<String> { None }

#[cfg(windows)]
fn gpu_name() -> Option<String> {
    use crate::registry as reg;
    use windows::Win32::System::Registry::HKEY_LOCAL_MACHINE;
    const CLASS: &str = r"SYSTEM\CurrentControlSet\Control\Class\{4d36e968-e325-11ce-bfc1-08002be10318}";
    let class = reg::open(HKEY_LOCAL_MACHINE, CLASS)?;
    let subkeys = reg::subkeys(class);
    reg::close(class);
    let mut fallback = None;
    for sub in subkeys.iter().filter(|s| s.chars().all(|c| c.is_ascii_digit())).take(8) {
        let Some(key) = reg::open(HKEY_LOCAL_MACHINE, &format!(r"{CLASS}\{sub}")) else { continue };
        let desc = reg::string_value(key, "DriverDesc");
        reg::close(key);
        let Some(desc) = desc.filter(|d| !d.trim().is_empty()) else { continue };
        if desc.starts_with("Microsoft Basic") {
            fallback.get_or_insert(desc);
            continue;
        }
        return Some(desc);
    }
    fallback
}
#[cfg(not(windows))]
fn gpu_name() -> Option<String> { None }

#[cfg(windows)]
fn system_environment(name: &str) -> Option<String> {
    use crate::registry as reg;
    use windows::Win32::System::Registry::HKEY_LOCAL_MACHINE;
    let key = reg::open(HKEY_LOCAL_MACHINE, r"SYSTEM\CurrentControlSet\Control\Session Manager\Environment")?;
    let value = reg::string_value(key, name);
    reg::close(key);
    value.filter(|v| !v.trim().is_empty())
}
#[cfg(not(windows))]
fn system_environment(_name: &str) -> Option<String> { None }

#[cfg(windows)]
fn cpu_features() -> Option<(bool, bool, bool)> {
    use windows::Win32::System::Threading::{IsProcessorFeaturePresent, PROCESSOR_FEATURE_ID};
    let has = |id: u32| unsafe { IsProcessorFeaturePresent(PROCESSOR_FEATURE_ID(id)).as_bool() };
    Some((has(39), has(40), has(41)))
}
#[cfg(not(windows))]
fn cpu_features() -> Option<(bool, bool, bool)> { None }

#[cfg(windows)]
fn ram_total_mb() -> Option<u64> {
    use windows::Win32::System::SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX};
    let mut status = MEMORYSTATUSEX { dwLength: std::mem::size_of::<MEMORYSTATUSEX>() as u32, ..Default::default() };
    unsafe { GlobalMemoryStatusEx(&mut status) }.ok()?;
    Some(status.ullTotalPhys / (1024 * 1024)).filter(|mb| *mb > 0)
}
#[cfg(not(windows))]
fn ram_total_mb() -> Option<u64> { None }

#[cfg(windows)]
fn board_and_model() -> (Option<String>, Option<String>) {
    use crate::registry as reg;
    use windows::Win32::System::Registry::HKEY_LOCAL_MACHINE;
    let Some(key) = reg::open(HKEY_LOCAL_MACHINE, r"HARDWARE\DESCRIPTION\System\BIOS") else { return (None, None) };
    let read = |name: &str| reg::string_value(key, name).map(|v| v.trim().to_string()).filter(|v| !v.is_empty() && !placeholder(v));
    let pair = |a: Option<String>, b: Option<String>| match (a, b) {
        (Some(a), Some(b)) if b.starts_with(&a) => label(&b),
        (Some(a), Some(b)) => label(&format!("{a} {b}")),
        (a, b) => a.or(b).as_deref().and_then(label),
    };
    let board = pair(read("BaseBoardManufacturer"), read("BaseBoardProduct"));
    let model = pair(read("SystemManufacturer"), read("SystemProductName"));
    reg::close(key);
    (board, model)
}
#[cfg(not(windows))]
fn board_and_model() -> (Option<String>, Option<String>) { (None, None) }

fn placeholder(value: &str) -> bool {
    let v = value.to_ascii_lowercase();
    ["to be filled by o.e.m.", "default string", "system product name", "system manufacturer", "not applicable", "none", "o.e.m."].iter().any(|p| v == *p)
}

#[cfg(windows)]
fn region() -> Option<String> {
    use crate::registry as reg;
    use windows::Win32::System::Registry::HKEY_CURRENT_USER;
    let key = reg::open(HKEY_CURRENT_USER, r"Control Panel\International\Geo")?;
    let name = reg::string_value(key, "Name");
    reg::close(key);
    name.map(|n| n.trim().to_ascii_uppercase()).filter(|n| n.len() == 2 && n.chars().all(|c| c.is_ascii_uppercase()))
}
#[cfg(not(windows))]
fn region() -> Option<String> { None }

const AVX2_ONLY: [(&str, &str); 1] = [("cline", "Cline")];

pub fn unsupported_cli(bin: &str) -> Option<String> {
    let (_, name) = AVX2_ONLY.iter().find(|(b, _)| *b == bin)?;
    unsupported_reason(name, profile())
}

fn unsupported_reason(name: &str, machine: &Value) -> Option<String> {
    if machine["avx2"].as_bool() != Some(false) { return None; }
    let cpu = machine["cpu"].as_str().unwrap_or("this processor");
    Some(format!("{name} needs a processor with AVX2, and {cpu} does not have it. {name} has no build for older processors, so use another agent CLI on this computer."))
}

pub fn sanitize(v: &Value) -> Option<Value> {
    let mut out = Map::new();
    if let Some(arch) = v["arch"].as_str().filter(|a| ["x64", "arm64", "x86", "other"].contains(a)) { out.insert("arch".into(), json!(arch)); }
    for key in ["cpu", "gpu", "board", "model"] {
        if let Some(text) = v[key].as_str().and_then(label) { out.insert(key.into(), json!(text)); }
    }
    if let Some(n) = v["threads"].as_u64().filter(|n| *n <= 1024) { out.insert("threads".into(), json!(n)); }
    if let Some(n) = v["ramMb"].as_u64().filter(|n| *n <= 16_777_216) { out.insert("ramMb".into(), json!(n)); }
    for key in ["avx", "avx2", "avx512"] {
        if let Some(b) = v[key].as_bool() { out.insert(key.into(), json!(b)); }
    }
    if let Some(region) = v["region"].as_str().filter(|r| r.len() == 2 && r.chars().all(|c| c.is_ascii_uppercase())) { out.insert("region".into(), json!(region)); }
    (!out.is_empty()).then(|| Value::Object(out))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn profile_reads_this_computer_without_identifiers() {
        let p = profile();
        assert!(["x64", "arm64", "x86", "other"].contains(&p["arch"].as_str().unwrap()));
        assert_eq!(sanitize(p).as_ref(), Some(p), "the profile already has the travelling shape");
        let text = p.to_string().to_ascii_lowercase();
        if let Ok(user) = std::env::var("USERNAME") { if user.len() > 3 { assert!(!text.contains(&user.to_ascii_lowercase())); } }
        if let Ok(host) = std::env::var("COMPUTERNAME") { if host.len() > 3 { assert!(!text.contains(&host.to_ascii_lowercase())); } }
    }

    #[test]
    fn sanitize_keeps_fixed_fields_and_drops_everything_else() {
        let out = sanitize(&json!({"arch":"x64","cpu":"AMD Athlon(tm) X4 860K Quad Core Processor\u{0}<script>","threads":4,"avx":true,"avx2":false,
            "ramMb":8192,"gpu":"NVIDIA GeForce GT 730","board":"ASUSTeK A88XM-A","region":"RS","ipCountry":"US","serial":"ABC123","threadsx":1})).unwrap();
        assert_eq!(out["cpu"], "AMD Athlon(tm) X4 860K Quad Core Processor script");
        assert_eq!(out["avx2"], false);
        assert_eq!(out["region"], "RS");
        assert!(out.get("ipCountry").is_none() && out.get("serial").is_none() && out.get("threadsx").is_none());
        assert!(sanitize(&json!({"arch":"sparc","region":"rs","threads":-1})).is_none());
    }

    #[test]
    fn only_avx2_only_clis_on_processors_without_avx2_are_refused() {
        let old = json!({"cpu":"AMD Athlon(tm) X4 840 Quad Core Processor","avx2":false});
        let modern = json!({"cpu":"AMD Ryzen 7 5800X","avx2":true});
        assert!(unsupported_reason("Cline", &old).unwrap().contains("AVX2"));
        assert!(unsupported_reason("Cline", &modern).is_none());
        assert!(unsupported_reason("Cline", &json!({})).is_none(), "unknown support never refuses");
        assert!(unsupported_cli("opencode").is_none() && unsupported_cli("codex").is_none());
    }
}
