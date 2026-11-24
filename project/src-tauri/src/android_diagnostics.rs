use crate::fault_log::FaultLog;
use serde_json::Value;
use std::sync::{Mutex, MutexGuard, OnceLock};

const FAULTS: &[&str] = &[
    "decode-error",
    "capture-failed",
    "video-unavailable",
    "emulator-disconnected",
    "touch-failed",
    "emulator-exit",
    "preview-timeout",
    "renderer-error",
];

fn log() -> MutexGuard<'static, FaultLog> {
    static LOG: OnceLock<Mutex<FaultLog>> = OnceLock::new();
    LOG.get_or_init(|| Mutex::new(FaultLog::new("android", FAULTS))).lock().unwrap_or_else(|e| e.into_inner())
}

pub fn fault(code: &str) {
    log().fault(code);
}

#[cfg(debug_assertions)]
pub fn debug(payload: &Value) -> Value {
    log().debug(payload)
}
