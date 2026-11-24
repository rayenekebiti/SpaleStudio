use serde_json::{json, Value};
use std::collections::{BTreeSet, HashMap};
use std::sync::{Condvar, Mutex, OnceLock};
use std::time::{Duration, Instant};

const TIMEOUT: Duration = Duration::from_secs(8);
const MAX_WINDOWS: usize = 128;
const PREPARE: &str = "agent-drafts:prepare-close";
const RELEASE: &str = "agent-drafts:release-close";
type Result<T> = std::result::Result<T, String>;
type Emit<'a> = dyn Fn(&str, &str, Value) + 'a;

#[derive(Default)]
struct State {
    registered: BTreeSet<String>,
    epoch: u64,
    pending: Option<Pending>,
}
struct Pending {
    request: String,
    actual: BTreeSet<String>,
    expected: BTreeSet<String>,
    acknowledgements: HashMap<String, bool>,
    epoch: u64,
    ready: bool,
    failed: Option<String>,
}
#[derive(Default)]
struct Coordinator {
    state: Mutex<State>,
    changed: Condvar,
}
fn coordinator() -> &'static Coordinator {
    static INSTANCE: OnceLock<Coordinator> = OnceLock::new();
    INSTANCE.get_or_init(Coordinator::default)
}
fn valid_label(label: &str) -> bool {
    !label.is_empty()
        && label.len() <= 128
        && label
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b':' | b'/'))
}
fn labels(values: Vec<String>) -> Result<BTreeSet<String>> {
    if values.len() > MAX_WINDOWS || values.iter().any(|s| !valid_label(s)) {
        return Err("Invalid draft close window list.".into());
    }
    Ok(values.into_iter().collect())
}
fn clean_error(raw: &str) -> String {
    raw.chars()
        .filter(|c| !c.is_control() && !matches!(c,'\u{202a}'..='\u{202e}'|'\u{2066}'..='\u{2069}'))
        .take(256)
        .collect::<String>()
        .trim()
        .to_string()
}
fn nonce() -> Result<String> {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes).map_err(|_| "Could not create a safe draft close request.")?;
    Ok(bytes.iter().map(|b| format!("{b:02x}")).collect())
}
impl Coordinator {
    fn register(&self, label: &str) -> Result<()> {
        if !valid_label(label) {
            return Err("Invalid draft window identity.".into());
        }
        let mut state = self
            .state
            .lock()
            .map_err(|_| "Draft close coordinator is unavailable.")?;
        if state.registered.len() >= MAX_WINDOWS && !state.registered.contains(label) {
            return Err("Too many draft windows are registered.".into());
        }
        state.registered.insert(label.to_string());
        state.epoch = state.epoch.wrapping_add(1);
        if let Some(pending) = state.pending.as_mut() {
            pending.failed.get_or_insert_with(|| "A draft window opened or reloaded while closing. Retry close after it is ready.".into());
        }
        self.changed.notify_all();
        Ok(())
    }
    fn unregister(&self, label: &str) -> Result<()> {
        let mut state = self
            .state
            .lock()
            .map_err(|_| "Draft close coordinator is unavailable.")?;
        if state.registered.remove(label) {
            state.epoch = state.epoch.wrapping_add(1);
            if let Some(pending) = state.pending.as_mut() {
                pending.failed.get_or_insert_with(|| "A draft window disappeared while closing. Draft saving could not be confirmed.".into());
            }
            self.changed.notify_all();
        }
        Ok(())
    }
    fn ack(&self, label: &str, request: &str, ok: bool, error: &str) -> Result<()> {
        let mut state = self
            .state
            .lock()
            .map_err(|_| "Draft close coordinator is unavailable.")?;
        let pending = state
            .pending
            .as_mut()
            .ok_or("No draft close request is pending.")?;
        if pending.request != request || !pending.expected.contains(label) {
            return Err("Draft acknowledgement does not belong to this request/window.".into());
        }
        if let Some(previous) = pending.acknowledgements.get(label) {
            if *previous != ok {
                pending.failed.get_or_insert_with(|| {
                    "A window sent conflicting draft acknowledgements. Close was cancelled.".into()
                });
                self.changed.notify_all();
                return Err("Conflicting draft acknowledgement.".into());
            }
            return Ok(());
        }
        pending.acknowledgements.insert(label.to_string(), ok);
        if !ok {
            let reason = clean_error(error);
            pending.failed.get_or_insert_with(|| {
                if reason.is_empty() {
                    "A window could not save its agent drafts. Keep it open and retry.".into()
                } else {
                    format!("Agent drafts were not saved: {reason}")
                }
            });
        }
        self.changed.notify_all();
        Ok(())
    }
    fn prepare(&self, actual: Vec<String>, emit: &Emit<'_>, timeout: Duration) -> Result<String> {
        let actual = labels(actual)?;
        let request = nonce()?;
        let expected = {
            let mut state = self
                .state
                .lock()
                .map_err(|_| "Draft close coordinator is unavailable.")?;
            if state.pending.is_some() {
                return Err("Another draft close request is already in progress.".into());
            }
            let expected: BTreeSet<String> =
                actual.intersection(&state.registered).cloned().collect();
            state.pending = Some(Pending {
                request: request.clone(),
                actual,
                expected: expected.clone(),
                acknowledgements: HashMap::new(),
                epoch: state.epoch,
                ready: false,
                failed: None,
            });
            expected
        };
        for label in &expected {
            emit(label, PREPARE, json!({"requestId":request}));
        }
        let deadline = Instant::now() + timeout.min(TIMEOUT);
        let outcome = (|| {
            let mut state = self
                .state
                .lock()
                .map_err(|_| "Draft close coordinator is unavailable.")?;
            loop {
                let pending = state
                    .pending
                    .as_ref()
                    .filter(|p| p.request == request)
                    .ok_or("Draft close request was cancelled.")?;
                if let Some(reason) = &pending.failed {
                    return Err(reason.clone());
                }
                if pending.epoch != state.epoch {
                    return Err("Draft window ownership changed while closing.".into());
                }
                if pending
                    .expected
                    .iter()
                    .all(|label| pending.acknowledgements.get(label) == Some(&true))
                {
                    state.pending.as_mut().unwrap().ready = true;
                    return Ok(request.clone());
                }
                let remaining = deadline.saturating_duration_since(Instant::now());
                if remaining.is_zero() {
                    return Err(
                        "Timed out waiting for agent drafts to be saved. No window was closed."
                            .into(),
                    );
                }
                let (next, _) = self
                    .changed
                    .wait_timeout(state, remaining)
                    .map_err(|_| "Draft close coordinator is unavailable.")?;
                state = next;
            }
        })();
        if outcome.is_err() {
            let _ = self.release(&request, emit);
        }
        outcome
    }
    fn validate(&self, request: &str, actual: Vec<String>) -> Result<()> {
        let actual = labels(actual)?;
        let state = self
            .state
            .lock()
            .map_err(|_| "Draft close coordinator is unavailable.")?;
        let pending = state
            .pending
            .as_ref()
            .filter(|p| p.request == request)
            .ok_or("Draft close request is no longer active.")?;
        if let Some(reason) = &pending.failed {
            return Err(reason.clone());
        }
        if !pending.ready || pending.epoch != state.epoch || pending.actual != actual {
            return Err("Draft windows changed before close could finish. Retry close.".into());
        }
        Ok(())
    }
    fn release(&self, request: &str, emit: &Emit<'_>) -> Result<()> {
        let pending = {
            let mut state = self
                .state
                .lock()
                .map_err(|_| "Draft close coordinator is unavailable.")?;
            if !state.pending.as_ref().is_some_and(|p| p.request == request) {
                return Err("Draft close request is no longer active.".into());
            }
            let pending = state.pending.take().unwrap();
            self.changed.notify_all();
            pending
        };
        for label in pending.expected {
            emit(&label, RELEASE, json!({"requestId":pending.request}));
        }
        Ok(())
    }
}

pub fn register(label: &str) -> Result<()> {
    coordinator().register(label)
}
pub fn unregister(label: &str) -> Result<()> {
    coordinator().unregister(label)
}
pub fn ack(label: &str, request: &str, ok: bool, error: &str) -> Result<()> {
    coordinator().ack(label, request, ok, error)
}
pub fn prepare(actual: Vec<String>, emit: &Emit<'_>) -> Result<String> {
    coordinator().prepare(actual, emit, TIMEOUT)
}
pub fn validate(request: &str, actual: Vec<String>) -> Result<()> {
    coordinator().validate(request, actual)
}
pub fn release(request: &str, emit: &Emit<'_>) -> Result<()> {
    coordinator().release(request, emit)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;
    fn main_window() -> Vec<String> {
        vec!["main".into()]
    }
    #[test]
    fn exact_nonce_and_expected_window_are_required() {
        let c = Coordinator::default();
        c.register("main").unwrap();
        let token = c
            .prepare(
                main_window(),
                &|label, event, payload| {
                    assert_eq!(event, PREPARE);
                    let request = payload["requestId"].as_str().unwrap();
                    assert_eq!(request.len(), 64);
                    assert!(c.ack(label, "wrong", true, "").is_err());
                    assert!(c.ack("unknown", request, true, "").is_err());
                    c.ack(label, request, true, "").unwrap();
                },
                Duration::from_millis(50),
            )
            .unwrap();
        c.validate(&token, main_window()).unwrap();
        c.release(&token, &|_, _, _| {}).unwrap();
        assert!(c.ack("main", &token, true, "").is_err());
    }
    #[test]
    fn no_ack_times_out_and_unlocks_every_expected_renderer() {
        let c = Coordinator::default();
        c.register("main").unwrap();
        c.register("float-1").unwrap();
        let events = Mutex::new(Vec::new());
        let started = Instant::now();
        let result = c.prepare(
            vec!["main".into(), "float-1".into()],
            &|label, event, _| {
                events
                    .lock()
                    .unwrap()
                    .push((label.to_string(), event.to_string()))
            },
            Duration::from_millis(20),
        );
        assert!(result.unwrap_err().contains("Timed out"));
        assert!(started.elapsed() < Duration::from_secs(1));
        let events = events.lock().unwrap();
        assert_eq!(events.iter().filter(|(_, e)| e == PREPARE).count(), 2);
        assert_eq!(events.iter().filter(|(_, e)| e == RELEASE).count(), 2);
        assert!(c.state.lock().unwrap().pending.is_none());
    }
    #[test]
    fn failed_disk_ack_cannot_be_overridden_by_a_later_success() {
        let c = Coordinator::default();
        c.register("main").unwrap();
        let releases = Mutex::new(0);
        let result = c.prepare(
            main_window(),
            &|label, event, payload| {
                if event == PREPARE {
                    let request = payload["requestId"].as_str().unwrap();
                    c.ack(label, request, false, "Disk write failed\nretry")
                        .unwrap();
                    assert!(c.ack(label, request, true, "").is_err());
                } else {
                    *releases.lock().unwrap() += 1;
                }
            },
            Duration::from_millis(50),
        );
        assert!(result.unwrap_err().contains("Disk write failed"));
        assert_eq!(*releases.lock().unwrap(), 1);
    }
    #[test]
    fn identical_duplicate_ack_is_idempotent_but_conflicting_ack_fails_closed() {
        let c = Coordinator::default();
        c.register("main").unwrap();
        let result = c.prepare(
            main_window(),
            &|label, event, payload| {
                if event == PREPARE {
                    let request = payload["requestId"].as_str().unwrap();
                    c.ack(label, request, true, "").unwrap();
                    c.ack(label, request, true, "").unwrap();
                    assert!(c.ack(label, request, false, "not saved").is_err());
                }
            },
            Duration::from_millis(50),
        );
        assert!(result.unwrap_err().contains("conflicting"));
    }
    #[test]
    fn registering_or_reloading_during_prepare_invalidates_it() {
        for label in ["main", "float-new"] {
            let c = Coordinator::default();
            c.register("main").unwrap();
            let result = c.prepare(
                main_window(),
                &|source, event, payload| {
                    if event == PREPARE {
                        c.ack(source, payload["requestId"].as_str().unwrap(), true, "")
                            .unwrap();
                        c.register(label).unwrap();
                    }
                },
                Duration::from_millis(50),
            );
            assert!(result.unwrap_err().contains("opened or reloaded"));
            assert!(c.state.lock().unwrap().pending.is_none());
        }
    }
    #[test]
    fn ready_prepare_still_rejects_a_late_new_window_or_conflicting_ack() {
        let c = Coordinator::default();
        c.register("main").unwrap();
        let token = c
            .prepare(
                main_window(),
                &|label, _, payload| {
                    c.ack(label, payload["requestId"].as_str().unwrap(), true, "")
                        .unwrap()
                },
                Duration::from_millis(50),
            )
            .unwrap();
        c.register("float-new").unwrap();
        assert!(c.validate(&token, main_window()).is_err());
        c.release(&token, &|_, _, _| {}).unwrap();
        let token = c
            .prepare(
                main_window(),
                &|label, _, payload| {
                    c.ack(label, payload["requestId"].as_str().unwrap(), true, "")
                        .unwrap()
                },
                Duration::from_millis(50),
            )
            .unwrap();
        assert!(c.ack("main", &token, false, "new edits").is_err());
        assert!(c.validate(&token, main_window()).is_err());
        c.release(&token, &|_, _, _| {}).unwrap();
    }
    #[test]
    fn actual_native_window_set_must_be_rechecked_after_ready() {
        let c = Coordinator::default();
        c.register("main").unwrap();
        let token = c
            .prepare(
                main_window(),
                &|label, _, payload| {
                    c.ack(label, payload["requestId"].as_str().unwrap(), true, "")
                        .unwrap()
                },
                Duration::from_millis(50),
            )
            .unwrap();
        assert!(c
            .validate(
                &token,
                vec!["main".into(), "float-created-but-not-ready".into()]
            )
            .is_err());
        assert!(c.validate(&token, vec![]).is_err());
        c.validate(&token, main_window()).unwrap();
    }
    #[test]
    fn concurrent_prepare_and_wrong_release_cannot_replace_an_active_request() {
        let c = Arc::new(Coordinator::default());
        c.register("main").unwrap();
        let (send, receive) = std::sync::mpsc::sync_channel(1);
        let worker = Arc::clone(&c);
        let thread = std::thread::spawn(move || {
            worker.prepare(
                main_window(),
                &|_, event, payload| {
                    if event == PREPARE {
                        send.send(payload["requestId"].as_str().unwrap().to_string())
                            .unwrap();
                    }
                },
                Duration::from_millis(500),
            )
        });
        let request = receive.recv_timeout(Duration::from_secs(1)).unwrap();
        assert!(c
            .prepare(main_window(), &|_, _, _| {}, Duration::from_millis(1))
            .unwrap_err()
            .contains("already"));
        assert!(c.release("wrong", &|_, _, _| {}).is_err());
        c.ack("main", &request, true, "").unwrap();
        let token = thread.join().unwrap().unwrap();
        assert_eq!(token, request);
        c.release(&request, &|_, _, _| {}).unwrap();
    }
    #[test]
    fn verified_native_unregister_invalidates_a_pending_request() {
        let c = Coordinator::default();
        c.register("main").unwrap();
        let result = c.prepare(
            main_window(),
            &|label, event, _| {
                if event == PREPARE {
                    c.unregister(label).unwrap();
                }
            },
            Duration::from_millis(50),
        );
        assert!(result.unwrap_err().contains("disappeared"));
    }
    #[test]
    fn unregistered_windows_have_no_editable_gui_state_but_late_registration_is_guarded() {
        let c = Coordinator::default();
        c.register("browser-other").unwrap();
        let count = Mutex::new(0);
        let token = c
            .prepare(
                main_window(),
                &|_, _, _| *count.lock().unwrap() += 1,
                Duration::from_millis(10),
            )
            .unwrap();
        assert_eq!(*count.lock().unwrap(), 0);
        c.validate(&token, main_window()).unwrap();
        c.register("main").unwrap();
        assert!(c.validate(&token, main_window()).is_err());
        c.release(&token, &|_, _, _| {}).unwrap();
    }
    #[test]
    fn window_registration_is_bounded_and_bad_labels_are_refused() {
        let c = Coordinator::default();
        assert!(c.register("bad\nlabel").is_err());
        for i in 0..MAX_WINDOWS {
            c.register(&format!("w-{i}")).unwrap();
        }
        assert!(c.register("overflow").is_err());
        assert!(c
            .prepare(
                vec!["x".into(); MAX_WINDOWS + 1],
                &|_, _, _| {},
                Duration::from_millis(1)
            )
            .is_err());
    }
    #[test]
    fn release_wakes_a_waiter_without_waiting_for_timeout() {
        let c = Arc::new(Coordinator::default());
        c.register("main").unwrap();
        let (send, receive) = std::sync::mpsc::sync_channel(1);
        let worker = Arc::clone(&c);
        let thread = std::thread::spawn(move || {
            worker.prepare(
                main_window(),
                &|_, event, payload| {
                    if event == PREPARE {
                        send.send(payload["requestId"].as_str().unwrap().to_string())
                            .unwrap();
                    }
                },
                TIMEOUT,
            )
        });
        let request = receive.recv_timeout(Duration::from_secs(1)).unwrap();
        let at = Instant::now();
        c.release(&request, &|_, _, _| {}).unwrap();
        assert!(thread.join().unwrap().unwrap_err().contains("cancelled"));
        assert!(at.elapsed() < Duration::from_secs(1));
    }
}
