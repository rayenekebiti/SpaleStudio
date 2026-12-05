use serde_json::{json, Value};
use std::sync::OnceLock;

fn profile() -> &'static Value {
    static PROFILE: OnceLock<Value> = OnceLock::new();
    PROFILE.get_or_init(read)
}

fn label(raw: &str) -> Option<String> {
    let kept: String = raw.chars().map(|c| if c.is_ascii_alphanumeric() || " ()@.,+_/:-".contains(c) { c } else { ' ' }).collect();
    let folded = kept.split_whitespace().collect::<Vec<_>>().join(" ");
    let clipped: String = folded.chars().take(96).collect();
    let clipped = clipped.trim().to_string();
    (!clipped.is_empty()).then_some(clipped)
}

fn read() -> Value {
    let mut out = json!({});
    if let Some(cpu) = cpu_model().as_deref().and_then(label) { out["cpu"] = json!(cpu); }
    if let Some(avx2) = has_avx2() { out["avx2"] = json!(avx2); }
    out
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
fn has_avx2() -> Option<bool> {
    use windows::Win32::System::Threading::{IsProcessorFeaturePresent, PROCESSOR_FEATURE_ID};
    Some(unsafe { IsProcessorFeaturePresent(PROCESSOR_FEATURE_ID(40)).as_bool() })
}
#[cfg(not(windows))]
fn has_avx2() -> Option<bool> { None }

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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_check_reads_only_the_processor_name_and_avx2() {
        let p = profile();
        assert!(p.as_object().unwrap().keys().all(|k| k == "cpu" || k == "avx2"));
        assert_eq!(label("AMD Athlon(tm) X4 860K Quad Core Processor\u{0}<script>").unwrap(), "AMD Athlon(tm) X4 860K Quad Core Processor script");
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
