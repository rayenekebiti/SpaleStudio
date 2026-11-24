use serde_json::{json, Value};
use std::time::{Duration, Instant};

const INTERVAL: Duration = Duration::from_secs(30);

pub struct FaultLog {
    component: &'static str,
    codes: &'static [&'static str],
    logged: Vec<Option<Instant>>,
    #[cfg(debug_assertions)]
    debug: bool,
    #[cfg(debug_assertions)]
    events: std::collections::VecDeque<Value>,
}

impl FaultLog {
    pub fn new(component: &'static str, codes: &'static [&'static str]) -> Self {
        Self {
            component,
            codes,
            logged: vec![None; codes.len()],
            #[cfg(debug_assertions)]
            debug: false,
            #[cfg(debug_assertions)]
            events: std::collections::VecDeque::new(),
        }
    }

    pub fn known(&self, code: &str) -> bool {
        self.codes.contains(&code)
    }

    pub fn accept(&mut self, code: &str, now: Instant) -> bool {
        let Some(index) = self.codes.iter().position(|known| *known == code) else {
            return false;
        };
        if self.logged[index].is_some_and(|at| now.saturating_duration_since(at) < INTERVAL) {
            return false;
        }
        self.logged[index] = Some(now);
        #[cfg(debug_assertions)]
        if self.debug {
            if self.events.len() >= 64 {
                self.events.pop_front();
            }
            self.events.push_back(json!({"at": crate::core::now_ms(), "code": code}));
        }
        true
    }

    pub fn fault(&mut self, code: &str) {
        if self.accept(code, Instant::now()) {
            crate::system::note_crash(&format!("[{}] {code}", self.component));
        }
    }

    #[cfg(debug_assertions)]
    pub fn debug(&mut self, payload: &Value) -> Value {
        if let Some(on) = payload["enabled"].as_bool() {
            self.debug = on;
            if !on {
                self.events.clear();
            }
        }
        json!({"enabled": self.debug, "events": self.events})
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_known_fault_is_logged_once_per_interval_and_an_unknown_one_never() {
        let mut log = FaultLog::new("fixture", &["one", "two"]);
        let now = Instant::now();
        assert!(log.accept("one", now));
        assert!(!log.accept("one", now + Duration::from_secs(29)));
        assert!(log.accept("one", now + Duration::from_secs(30)));
        assert!(log.accept("two", now));
        assert!(!log.accept("C:/private/key", now));
        assert!(log.known("two") && !log.known("three"));
    }
}
