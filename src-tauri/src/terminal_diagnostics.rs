use crate::fault_log::FaultLog;
use serde_json::{json, Value};
use std::sync::{Mutex, MutexGuard, OnceLock};

const FAULTS: &[&str] = &[
    "init-failed",
    "renderer-error",
    "renderer-unresponsive",
    "context-lost",
    "zero-size",
    "replay-failed",
    "pty-start-failed",
    "pty-read-failed",
    "pty-write-failed",
    "pty-resize-failed",
    "pty-exit-failed",
    "paint-timeout",
];

fn log() -> MutexGuard<'static, FaultLog> {
    static LOG: OnceLock<Mutex<FaultLog>> = OnceLock::new();
    LOG.get_or_init(|| Mutex::new(FaultLog::new("terminal", FAULTS))).lock().unwrap_or_else(|e| e.into_inner())
}

pub fn fault(code: &str) {
    log().fault(code);
}

pub fn handle(op: &str, payload: &Value) -> Value {
    if op != "fault" {
        return json!({"ok": false, "error": "unknown terminal diagnostics operation"});
    }
    let code = payload["code"].as_str().unwrap_or("");
    if !log().known(code) {
        return json!({"ok": false, "error": "unknown terminal fault"});
    }
    fault(code);
    json!({"ok": true})
}

#[cfg(debug_assertions)]
pub fn debug(payload: &Value) -> Value {
    log().debug(payload)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_listed_fault_is_accepted() {
        assert_eq!(handle("report", &json!({"mounts": 4}))["ok"], false);
        assert_eq!(handle("fault", &json!({"code": "C:/private/key"}))["ok"], false);
    }
}
