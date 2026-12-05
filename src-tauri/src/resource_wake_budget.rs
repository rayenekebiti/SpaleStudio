use serde_json::{json, Value};
use std::collections::HashMap;
use std::hash::{Hash, Hasher};
use std::sync::{Mutex, OnceLock};

pub const MAX_WAKES: u32 = 3;
pub const MAX_RESPAWNS: u32 = 2;
const MAX_FIELD: usize = 512;

type Result<T> = std::result::Result<T, String>;

fn label_key(label: &str) -> String {
    label.to_string()
}

fn payload_hash(kind: &str, reason: &str, label: &str, ws: &str, scope: &str, gen: u64) -> u64 {
    let mut h = std::collections::hash_map::DefaultHasher::new();
    kind.hash(&mut h);
    reason.hash(&mut h);
    label.hash(&mut h);
    ws.hash(&mut h);
    scope.hash(&mut h);
    gen.hash(&mut h);
    h.finish()
}

fn new_payload_hash(id: &str, ws: &str, scope: &str, expected: u64, epoch: u64) -> u64 {
    let mut h = std::collections::hash_map::DefaultHasher::new();
    id.hash(&mut h);
    ws.hash(&mut h);
    scope.hash(&mut h);
    expected.hash(&mut h);
    epoch.hash(&mut h);
    h.finish()
}

#[derive(Default, Clone)]
struct AgentBudget {
    wake_committed: u32,
    respawn_committed: u32,
    wake_pending: u32,
    respawn_pending: u32,
}

impl AgentBudget {
    fn can_wake(&self) -> bool {
        self.wake_committed < MAX_WAKES
    }
    fn can_respawn_mail(&self) -> bool {
        self.respawn_committed < MAX_RESPAWNS && self.wake_committed < MAX_WAKES
    }
    fn wake_admits(&self) -> bool {
        self.wake_committed + self.wake_pending < MAX_WAKES
    }
    fn respawn_mail_admits(&self) -> bool {
        self.respawn_committed + self.respawn_pending < MAX_RESPAWNS
            && self.wake_committed + self.wake_pending < MAX_WAKES
    }
}

#[derive(Clone, Copy, PartialEq)]
enum ReqKind {
    Reserve,
    Charge,
}

#[derive(Clone, Copy, PartialEq)]
enum Phase {
    Pending,
    Committed,
    Cancelled,
    Denied,
    Allowed,
}

impl Phase {
    fn as_str(self) -> &'static str {
        match self {
            Phase::Pending => "pending",
            Phase::Committed => "committed",
            Phase::Cancelled => "cancelled",
            Phase::Denied => "denied",
            Phase::Allowed => "allowed",
        }
    }
}

#[derive(Clone)]
struct Request {
    kind: ReqKind,
    payload: u64,
    phase: Phase,
    label: String,
}

struct SwarmEntry {
    generation: u64,
    scope_id: String,
    creator_id: String,
    creator_payload: u64,
    agents: HashMap<String, AgentBudget>,
    requests: HashMap<String, Request>,
}

#[derive(Default)]
struct BudgetState {
    next_generation: u64,
    window_epoch: HashMap<String, u64>,
    swarms: HashMap<(String, String), SwarmEntry>,
    revisions: HashMap<(String, String), u64>,
}

fn state() -> &'static Mutex<BudgetState> {
    static S: OnceLock<Mutex<BudgetState>> = OnceLock::new();
    S.get_or_init(|| Mutex::new(BudgetState::default()))
}

impl BudgetState {
    fn epoch(&self, window: &str) -> u64 {
        *self.window_epoch.get(window).unwrap_or(&0)
    }

    fn entry(
        &mut self,
        window: &str,
        ws: &str,
        scope: &str,
        gen: u64,
        epoch: u64,
    ) -> Result<&mut SwarmEntry> {
        if self.epoch(window) != epoch {
            return Err("stale_document".into());
        }
        let e = self
            .swarms
            .get_mut(&(window.into(), ws.into()))
            .ok_or("unknown_swarm")?;
        if e.scope_id != scope {
            return Err("stale_scope".into());
        }
        if e.generation != gen {
            return Err("stale_generation".into());
        }
        Ok(e)
    }

    fn new_swarm(
        &mut self,
        window: &str,
        ws: &str,
        scope: &str,
        epoch: u64,
        expected_gen: u64,
        id: &str,
    ) -> Result<Value> {
        if ws.is_empty() || scope.is_empty() || id.is_empty() || ws.len() > MAX_FIELD || scope.len() > MAX_FIELD || id.len() > MAX_FIELD {
            return Err("invalid_request".into());
        }
        if self.epoch(window) != epoch {
            return Err("stale_document".into());
        }
        let key = (window.to_string(), ws.to_string());
        let payload = new_payload_hash(id, ws, scope, expected_gen, epoch);
        if let Some(e) = self.swarms.get(&key) {
            if e.creator_id == id {
                if e.creator_payload == payload {
                    return Ok(json!({
                        "ok": true, "generation": e.generation, "windowEpoch": epoch, "idempotent": true,
                        "thresholds": {"maxWakes": MAX_WAKES, "maxRespawns": MAX_RESPAWNS}
                    }));
                }
                return Err("payload_changed".into());
            }
        }
        let current_rev = *self.revisions.get(&key).unwrap_or(&0);
        if expected_gen != current_rev {
            return Err("stale_generation".into());
        }
        self.next_generation += 1;
        let generation = self.next_generation;
        self.revisions.insert(key.clone(), generation);
        self.swarms.insert(
            key,
            SwarmEntry {
                generation,
                scope_id: scope.into(),
                creator_id: id.into(),
                creator_payload: payload,
                agents: HashMap::new(),
                requests: HashMap::new(),
            },
        );
        Ok(json!({
            "ok": true, "generation": generation, "windowEpoch": epoch,
            "thresholds": {"maxWakes": MAX_WAKES, "maxRespawns": MAX_RESPAWNS}
        }))
    }

    fn reserve(
        &mut self,
        window: &str,
        ws: &str,
        scope: &str,
        gen: u64,
        epoch: u64,
        id: &str,
        label: &str,
    ) -> Result<Value> {
        let payload = payload_hash("reserve", "", label, ws, scope, gen);
        let e = self.entry(window, ws, scope, gen, epoch)?;
        if let Some(r) = e.requests.get(id) {
            if r.kind != ReqKind::Reserve {
                return Err("operation_changed".into());
            }
            if r.payload != payload {
                return Err("payload_changed".into());
            }
            return Ok(json!({"ok": true, "allowed": r.phase == Phase::Pending, "phase": r.phase.as_str(),
                "token": if r.phase == Phase::Pending { id } else { "" }, "idempotent": true}));
        }
        let b = e.agents.entry(label_key(label)).or_default();
        let allowed = b.wake_admits();
        if allowed {
            b.wake_pending += 1;
        }
        let phase = if allowed { Phase::Pending } else { Phase::Denied };
        e.requests
            .insert(id.into(), Request { kind: ReqKind::Reserve, payload, phase, label: label.into() });
        Ok(json!({"ok": true, "allowed": allowed, "phase": phase.as_str(), "token": if allowed { id } else { "" }}))
    }

    fn commit(
        &mut self,
        window: &str,
        ws: &str,
        scope: &str,
        gen: u64,
        epoch: u64,
        id: &str,
    ) -> Result<Value> {
        let e = self.entry(window, ws, scope, gen, epoch)?;
        let r = e.requests.get_mut(id).ok_or("unknown_reservation")?;
        if r.kind != ReqKind::Reserve {
            return Err("operation_changed".into());
        }
        match r.phase {
            Phase::Committed => Ok(json!({"ok": true, "committed": true, "idempotent": true})),
            Phase::Cancelled => Err("reservation_cancelled".into()),
            Phase::Denied => Err("reservation_denied".into()),
            Phase::Pending => {
                r.phase = Phase::Committed;
                let label = r.label.clone();
                let b = e.agents.entry(label_key(&label)).or_default();
                b.wake_pending = b.wake_pending.saturating_sub(1);
                b.wake_committed += 1;
                Ok(json!({"ok": true, "committed": true}))
            }
            Phase::Allowed => Err("operation_changed".into()),
        }
    }

    fn cancel(
        &mut self,
        window: &str,
        ws: &str,
        scope: &str,
        gen: u64,
        epoch: u64,
        id: &str,
    ) -> Result<Value> {
        let e = self.entry(window, ws, scope, gen, epoch)?;
        let r = e.requests.get_mut(id).ok_or("unknown_reservation")?;
        if r.kind != ReqKind::Reserve {
            return Err("operation_changed".into());
        }
        match r.phase {
            Phase::Committed => Ok(json!({"ok": true, "refunded": false})),
            Phase::Cancelled => Ok(json!({"ok": true, "refunded": true, "idempotent": true})),
            Phase::Denied => Ok(json!({"ok": true, "refunded": true})),
            Phase::Pending => {
                r.phase = Phase::Cancelled;
                let label = r.label.clone();
                if let Some(b) = e.agents.get_mut(&label_key(&label)) {
                    b.wake_pending = b.wake_pending.saturating_sub(1);
                }
                Ok(json!({"ok": true, "refunded": true}))
            }
            Phase::Allowed => Err("operation_changed".into()),
        }
    }

    fn charge(
        &mut self,
        window: &str,
        ws: &str,
        scope: &str,
        gen: u64,
        epoch: u64,
        id: &str,
        reason: &str,
        label: &str,
    ) -> Result<Value> {
        if reason != "respawn-mail" && reason != "respawn-wake" {
            return Err("invalid_reason".into());
        }
        let payload = payload_hash("charge", reason, label, ws, scope, gen);
        let e = self.entry(window, ws, scope, gen, epoch)?;
        if let Some(r) = e.requests.get(id) {
            if r.kind != ReqKind::Charge {
                return Err("operation_changed".into());
            }
            if r.payload != payload {
                return Err("payload_changed".into());
            }
            return Ok(json!({"ok": true, "allowed": r.phase == Phase::Allowed, "idempotent": true}));
        }
        let b = e.agents.entry(label_key(label)).or_default();
        let allowed = match reason {
            "respawn-mail" => b.respawn_mail_admits(),
            _ => b.wake_admits(),
        };
        if allowed {
            match reason {
                "respawn-mail" => {
                    b.respawn_committed += 1;
                    b.wake_committed += 1;
                }
                _ => b.wake_committed += 1,
            }
        }
        let phase = if allowed { Phase::Allowed } else { Phase::Denied };
        e.requests
            .insert(id.into(), Request { kind: ReqKind::Charge, payload, phase, label: label.into() });
        Ok(json!({"ok": true, "allowed": allowed}))
    }

    fn progress(
        &mut self,
        window: &str,
        ws: &str,
        scope: &str,
        gen: u64,
        epoch: u64,
        label: &str,
    ) -> Result<Value> {
        let e = self.entry(window, ws, scope, gen, epoch)?;
        if let Some(b) = e.agents.get_mut(&label_key(label)) {
            b.wake_committed = 0;
            b.respawn_committed = 0;
        }
        Ok(json!({"ok": true}))
    }

    fn drop_swarm(
        &mut self,
        window: &str,
        ws: &str,
        scope: &str,
        gen: u64,
        epoch: u64,
    ) -> Result<Value> {
        self.entry(window, ws, scope, gen, epoch)?;
        let key = (window.to_string(), ws.to_string());
        self.swarms.remove(&key);
        self.next_generation += 1;
        let revision = self.next_generation;
        self.revisions.insert(key, revision);
        Ok(json!({"ok": true, "revision": revision}))
    }

    fn snapshot(&self, window: &str, ws: &str, scope: &str, gen: u64) -> Result<Value> {
        let e = self
            .swarms
            .get(&(window.into(), ws.into()))
            .filter(|e| e.scope_id == scope && e.generation == gen)
            .ok_or("unknown_swarm")?;
        let by_label: Value = e
            .agents
            .iter()
            .map(|(k, b)| {
                (
                    k.clone(),
                    json!({
                        "wake": b.wake_committed, "respawn": b.respawn_committed,
                        "wakeSuppressed": b.wake_committed >= MAX_WAKES,
                        "respawnSuppressed": b.respawn_committed >= MAX_RESPAWNS,
                    }),
                )
            })
            .collect::<serde_json::Map<_, _>>()
            .into();
        Ok(json!({
            "ok": true, "generation": e.generation,
            "thresholds": {"maxWakes": MAX_WAKES, "maxRespawns": MAX_RESPAWNS},
            "byLabel": by_label
        }))
    }

    fn query(&self, window: &str, ws: &str, scope: &str, gen: u64, label: &str) -> Result<Value> {
        let e = self
            .swarms
            .get(&(window.into(), ws.into()))
            .filter(|e| e.scope_id == scope && e.generation == gen)
            .ok_or("unknown_swarm")?;
        let b = e.agents.get(&label_key(label)).cloned().unwrap_or_default();
        Ok(json!({
            "ok": true,
            "wake": b.wake_committed, "respawn": b.respawn_committed,
            "canWake": b.can_wake(), "canRespawnMail": b.can_respawn_mail()
        }))
    }

    fn reset_window(&mut self, window: &str) -> u64 {
        let next = self.epoch(window) + 1;
        self.window_epoch.insert(window.into(), next);
        self.swarms.retain(|(w, _), _| w != window);
        self.revisions.retain(|(w, _), _| w != window);
        next
    }
}

pub fn reset_for_window(window: &str) -> u64 {
    state()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .reset_window(window)
}

fn err(code: &str) -> Value {
    json!({"ok": false, "code": code})
}

fn req_str<'a>(v: Option<&'a str>) -> Result<&'a str> {
    match v {
        Some(s) if !s.is_empty() && s.len() <= MAX_FIELD => Ok(s),
        _ => Err("invalid_request".into()),
    }
}
fn req_gen(v: Option<u64>) -> Result<u64> {
    match v {
        Some(g) if g > 0 => Ok(g),
        _ => Err("invalid_request".into()),
    }
}
fn req_epoch(v: Option<u64>) -> Result<u64> {
    v.ok_or_else(|| "invalid_request".into())
}

pub fn handle(window: &str, op: &str, args: &Value) -> Value {
    let mut s = state().lock().unwrap_or_else(|e| e.into_inner());
    let o = args;
    let gs = |k: &str| o.get(k).and_then(Value::as_str);
    let gu = |k: &str| o.get(k).and_then(Value::as_u64);
    let mut run = || -> Result<Value> {
        match op {
            "CurrentEpoch" => Ok(json!({"ok": true, "windowEpoch": s.epoch(window)})),
            "New" => s.new_swarm(
                window,
                req_str(gs("workspaceId"))?,
                req_str(gs("scopeId"))?,
                req_epoch(gu("windowEpoch"))?,
                gu("generation").ok_or_else(|| "invalid_request".to_string())?,
                req_str(gs("id"))?,
            ),
            "Reserve" => s.reserve(
                window,
                req_str(gs("workspaceId"))?,
                req_str(gs("scopeId"))?,
                req_gen(gu("generation"))?,
                req_epoch(gu("windowEpoch"))?,
                req_str(gs("id"))?,
                req_str(gs("label"))?,
            ),
            "Commit" => s.commit(
                window,
                req_str(gs("workspaceId"))?,
                req_str(gs("scopeId"))?,
                req_gen(gu("generation"))?,
                req_epoch(gu("windowEpoch"))?,
                req_str(gs("id"))?,
            ),
            "Cancel" => s.cancel(
                window,
                req_str(gs("workspaceId"))?,
                req_str(gs("scopeId"))?,
                req_gen(gu("generation"))?,
                req_epoch(gu("windowEpoch"))?,
                req_str(gs("id"))?,
            ),
            "Charge" => s.charge(
                window,
                req_str(gs("workspaceId"))?,
                req_str(gs("scopeId"))?,
                req_gen(gu("generation"))?,
                req_epoch(gu("windowEpoch"))?,
                req_str(gs("id"))?,
                req_str(gs("reason"))?,
                req_str(gs("label"))?,
            ),
            "Progress" => s.progress(
                window,
                req_str(gs("workspaceId"))?,
                req_str(gs("scopeId"))?,
                req_gen(gu("generation"))?,
                req_epoch(gu("windowEpoch"))?,
                req_str(gs("label"))?,
            ),
            "Drop" => s.drop_swarm(
                window,
                req_str(gs("workspaceId"))?,
                req_str(gs("scopeId"))?,
                req_gen(gu("generation"))?,
                req_epoch(gu("windowEpoch"))?,
            ),
            "Snapshot" => s.snapshot(
                window,
                req_str(gs("workspaceId"))?,
                req_str(gs("scopeId"))?,
                req_gen(gu("generation"))?,
            ),
            "Query" => s.query(
                window,
                req_str(gs("workspaceId"))?,
                req_str(gs("scopeId"))?,
                req_gen(gu("generation"))?,
                req_str(gs("label"))?,
            ),
            _ => Err("unknown_operation".into()),
        }
    };
    run().unwrap_or_else(|e| err(&e))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fresh() -> BudgetState {
        BudgetState::default()
    }
    fn gen_of(v: &Value) -> u64 {
        v["generation"].as_u64().unwrap()
    }
    fn launch(s: &mut BudgetState, id: &str) -> u64 {
        gen_of(&s.new_swarm("main", "w", "sc", 0, 0, id).unwrap())
    }

    #[test]
    fn thresholds_match_renderer_constants() {
        assert_eq!(MAX_WAKES, 3);
        assert_eq!(MAX_RESPAWNS, 2);
    }

    #[test]
    fn reserve_commit_charges_only_on_written_and_is_idempotent() {
        let mut s = fresh();
        let g = launch(&mut s, "d");
        assert_eq!(s.reserve("main", "w", "sc", g, 0, "r1", "Builder 1").unwrap()["allowed"], true);
        assert_eq!(s.query("main", "w", "sc", g, "Builder 1").unwrap()["wake"], 0);
        s.commit("main", "w", "sc", g, 0, "r1").unwrap();
        s.commit("main", "w", "sc", g, 0, "r1").unwrap();
        assert_eq!(s.query("main", "w", "sc", g, "Builder 1").unwrap()["wake"], 1);
    }

    #[test]
    fn cancel_releases_pending_and_cancel_after_commit_does_not_refund() {
        let mut s = fresh();
        let g = launch(&mut s, "d");
        s.reserve("main", "w", "sc", g, 0, "r1", "B").unwrap();
        s.cancel("main", "w", "sc", g, 0, "r1").unwrap();
        s.reserve("main", "w", "sc", g, 0, "r2", "B").unwrap();
        s.commit("main", "w", "sc", g, 0, "r2").unwrap();
        assert_eq!(s.query("main", "w", "sc", g, "B").unwrap()["wake"], 1);
        assert_eq!(s.cancel("main", "w", "sc", g, 0, "r2").unwrap()["refunded"], false);
        assert_eq!(s.query("main", "w", "sc", g, "B").unwrap()["wake"], 1);
    }

    #[test]
    fn respawn_mail_charges_both_respawn_wake_charges_only_wake() {
        let mut s = fresh();
        let g = launch(&mut s, "d");
        assert_eq!(s.charge("main", "w", "sc", g, 0, "c1", "respawn-mail", "B").unwrap()["allowed"], true);
        let q = s.query("main", "w", "sc", g, "B").unwrap();
        assert_eq!(q["wake"], 1);
        assert_eq!(q["respawn"], 1);
        s.charge("main", "w", "sc", g, 0, "c2", "respawn-wake", "B").unwrap();
        let q = s.query("main", "w", "sc", g, "B").unwrap();
        assert_eq!(q["wake"], 2);
        assert_eq!(q["respawn"], 1);
    }

    #[test]
    fn respawn_mail_gate_blocks_on_either_cap_at_the_boundary() {
        let mut s = fresh();
        let g = launch(&mut s, "d");
        assert_eq!(s.charge("main", "w", "sc", g, 0, "c1", "respawn-mail", "B").unwrap()["allowed"], true);
        assert_eq!(s.charge("main", "w", "sc", g, 0, "c2", "respawn-mail", "B").unwrap()["allowed"], true);
        assert_eq!(s.charge("main", "w", "sc", g, 0, "c3", "respawn-mail", "B").unwrap()["allowed"], false);
        let q = s.query("main", "w", "sc", g, "B").unwrap();
        assert_eq!(q["wake"], 2);
        assert_eq!(q["respawn"], 2);
    }

    #[test]
    fn wake_cap_is_three_and_reaches_the_boundary_before_blocking() {
        let mut s = fresh();
        let g = launch(&mut s, "d");
        for i in 0..3 {
            let id = format!("r{i}");
            assert_eq!(s.reserve("main", "w", "sc", g, 0, &id, "B").unwrap()["allowed"], true);
            s.commit("main", "w", "sc", g, 0, &id).unwrap();
        }
        assert_eq!(s.reserve("main", "w", "sc", g, 0, "r3", "B").unwrap()["allowed"], false);
        assert_eq!(s.query("main", "w", "sc", g, "B").unwrap()["canWake"], false);
    }

    #[test]
    fn progress_restores_attempts_but_leaves_an_in_flight_reservation() {
        let mut s = fresh();
        let g = launch(&mut s, "d");
        s.reserve("main", "w", "sc", g, 0, "a", "B").unwrap();
        s.commit("main", "w", "sc", g, 0, "a").unwrap();
        s.reserve("main", "w", "sc", g, 0, "b", "B").unwrap();
        s.progress("main", "w", "sc", g, 0, "B").unwrap();
        assert_eq!(s.query("main", "w", "sc", g, "B").unwrap()["wake"], 0);
        s.commit("main", "w", "sc", g, 0, "b").unwrap();
        assert_eq!(s.query("main", "w", "sc", g, "B").unwrap()["wake"], 1);
    }

    #[test]
    fn cross_window_and_scope_are_isolated() {
        let mut s = fresh();
        let a = launch(&mut s, "d1");
        let b = gen_of(&s.new_swarm("popout", "w", "sc", 0, 0, "d2").unwrap());
        s.charge("main", "w", "sc", a, 0, "c", "respawn-wake", "B").unwrap();
        assert_eq!(s.query("main", "w", "sc", a, "B").unwrap()["wake"], 1);
        assert_eq!(s.query("popout", "w", "sc", b, "B").unwrap()["wake"], 0);
    }

    #[test]
    fn a_pending_reserve_plus_respawn_mail_cannot_overshoot_the_wake_cap() {
        let mut s = fresh();
        let g = launch(&mut s, "d");
        s.charge("main", "w", "sc", g, 0, "a", "respawn-wake", "B").unwrap();
        s.charge("main", "w", "sc", g, 0, "b", "respawn-wake", "B").unwrap();
        s.reserve("main", "w", "sc", g, 0, "pending", "B").unwrap();
        assert_eq!(
            s.charge("main", "w", "sc", g, 0, "mail", "respawn-mail", "B").unwrap()["allowed"],
            false
        );
        s.commit("main", "w", "sc", g, 0, "pending").unwrap();
        let q = s.query("main", "w", "sc", g, "B").unwrap();
        assert_eq!(q["wake"], 3);
        assert_eq!(q["respawn"], 0);
    }

    #[test]
    fn b_late_new_cannot_delete_a_newer_generation() {
        let mut s = fresh();
        let g1 = launch(&mut s, "doc1");
        let g2 = gen_of(&s.new_swarm("main", "w", "sc", 0, g1, "doc2").unwrap());
        assert_ne!(g1, g2);
        s.charge("main", "w", "sc", g2, 0, "x", "respawn-wake", "B").unwrap();
        assert_eq!(s.new_swarm("main", "w", "sc", 0, g1, "late").unwrap_err(), "stale_generation");
        assert_eq!(s.query("main", "w", "sc", g2, "B").unwrap()["wake"], 1);
    }

    #[test]
    fn b_duplicate_new_same_id_is_idempotent_not_a_reset() {
        let mut s = fresh();
        let g1 = launch(&mut s, "doc1");
        s.charge("main", "w", "sc", g1, 0, "x", "respawn-wake", "B").unwrap();
        let again = s.new_swarm("main", "w", "sc", 0, 0, "doc1").unwrap();
        assert_eq!(gen_of(&again), g1);
        assert_eq!(again["idempotent"], true);
        assert_eq!(s.query("main", "w", "sc", g1, "B").unwrap()["wake"], 1);
    }

    #[test]
    fn b_replacing_the_scope_invalidates_the_old_scope_handle() {
        let mut s = fresh();
        let g1 = launch(&mut s, "doc1");
        let g2 = gen_of(&s.new_swarm("main", "w", "new", 0, g1, "doc2").unwrap());
        assert_eq!(
            s.charge("main", "w", "sc", g1, 0, "old", "respawn-wake", "B").unwrap_err(),
            "stale_scope"
        );
        assert!(s.charge("main", "w", "new", g2, 0, "ok", "respawn-wake", "B").is_ok());
    }

    #[test]
    fn b_missing_epoch_on_new_is_rejected_via_dispatch() {
        assert_eq!(handle("main", "New", &json!({"workspaceId": "w", "scopeId": "sc"}))["code"], "invalid_request");
    }

    #[test]
    fn stale_generation_rejects_late_drop_progress_and_charge_not_just_commit() {
        let mut s = fresh();
        let g1 = launch(&mut s, "doc1");
        let g2 = gen_of(&s.new_swarm("main", "w", "sc", 0, g1, "doc2").unwrap());
        assert_ne!(g1, g2);
        for op in ["Charge", "Progress", "Drop", "Reserve", "Commit"] {
            let r = match op {
                "Charge" => s.charge("main", "w", "sc", g1, 0, "x", "respawn-wake", "B"),
                "Progress" => s.progress("main", "w", "sc", g1, 0, "B"),
                "Drop" => s.drop_swarm("main", "w", "sc", g1, 0),
                "Reserve" => s.reserve("main", "w", "sc", g1, 0, "x", "B"),
                _ => s.commit("main", "w", "sc", g1, 0, "x"),
            };
            assert_eq!(r.unwrap_err(), "stale_generation", "{op}");
        }
        assert!(s.charge("main", "w", "sc", g2, 0, "ok", "respawn-wake", "B").is_ok());
    }

    #[test]
    fn late_commit_after_new_generation_is_rejected_not_double_spent() {
        let mut s = fresh();
        let g1 = launch(&mut s, "doc1");
        s.reserve("main", "w", "sc", g1, 0, "stale", "B").unwrap();
        let g2 = gen_of(&s.new_swarm("main", "w", "sc", 0, g1, "doc2").unwrap());
        s.reserve("main", "w", "sc", g2, 0, "fresh", "B").unwrap();
        s.commit("main", "w", "sc", g2, 0, "fresh").unwrap();
        assert_eq!(s.commit("main", "w", "sc", g1, 0, "stale").unwrap_err(), "stale_generation");
        assert_eq!(s.query("main", "w", "sc", g2, "B").unwrap()["wake"], 1);
    }

    #[test]
    fn reload_resets_the_window_budget_without_touching_other_windows() {
        let mut s = fresh();
        let a = launch(&mut s, "doc1");
        let other = gen_of(&s.new_swarm("popout", "w2", "sc", 0, 0, "doc2").unwrap());
        s.charge("main", "w", "sc", a, 0, "c", "respawn-wake", "B").unwrap();
        s.charge("popout", "w2", "sc", other, 0, "c", "respawn-wake", "B").unwrap();
        let next = s.reset_window("main");
        assert_eq!(
            s.charge("main", "w", "sc", a, 0, "c2", "respawn-wake", "B").unwrap_err(),
            "stale_document"
        );
        assert_eq!(s.query("popout", "w2", "sc", other, "B").unwrap()["wake"], 1);
        let a2 = gen_of(&s.new_swarm("main", "w", "sc", next, 0, "doc3").unwrap());
        assert_eq!(s.query("main", "w", "sc", a2, "B").unwrap()["wake"], 0);
    }

    #[test]
    fn concurrent_last_slot_cannot_be_double_spent() {
        let mut s = fresh();
        let g = launch(&mut s, "d");
        for id in ["w0", "w1"] {
            s.reserve("main", "w", "sc", g, 0, id, "B").unwrap();
            s.commit("main", "w", "sc", g, 0, id).unwrap();
        }
        let first = s.reserve("main", "w", "sc", g, 0, "race-a", "B").unwrap();
        let second = s.reserve("main", "w", "sc", g, 0, "race-b", "B").unwrap();
        assert_eq!(first["allowed"], true);
        assert_eq!(second["allowed"], false);
        s.commit("main", "w", "sc", g, 0, "race-a").unwrap();
        assert_eq!(s.query("main", "w", "sc", g, "B").unwrap()["wake"], 3);
    }

    #[test]
    fn c_empty_or_missing_fields_are_rejected_not_coerced() {
        assert_eq!(handle("main", "New", &json!({}))["code"], "invalid_request");
        let r = handle("main", "Reserve", &json!({"generation": 1}));
        assert_eq!(r["code"], "invalid_request");
        assert_eq!(r["allowed"], Value::Null);
        assert_eq!(handle("main", "Charge", &json!({"workspaceId":"w","scopeId":"sc","windowEpoch":0,"generation":0,"id":"x","reason":"respawn-wake","label":"B"}))["code"], "invalid_request");
    }

    #[test]
    fn b_mutated_payload_under_same_id_is_rejected() {
        let mut s = fresh();
        let g = launch(&mut s, "d");
        s.reserve("main", "w", "sc", g, 0, "r1", "B").unwrap();
        assert_eq!(s.reserve("main", "w", "sc", g, 0, "r1", "OTHER").unwrap_err(), "payload_changed");
        s.charge("main", "w", "sc", g, 0, "c1", "respawn-wake", "B").unwrap();
        assert_eq!(s.charge("main", "w", "sc", g, 0, "c1", "respawn-mail", "B").unwrap_err(), "payload_changed");
    }

    #[test]
    fn d_same_id_cannot_change_operation_reserve_then_charge() {
        let mut s = fresh();
        let g = launch(&mut s, "d");
        s.reserve("main", "w", "sc", g, 0, "same", "B").unwrap();
        assert_eq!(
            s.charge("main", "w", "sc", g, 0, "same", "respawn-wake", "B").unwrap_err(),
            "operation_changed"
        );
        s.commit("main", "w", "sc", g, 0, "same").unwrap();
        assert_eq!(s.query("main", "w", "sc", g, "B").unwrap()["wake"], 1);
    }

    #[test]
    fn d_denied_reserve_replay_returns_denied_even_after_progress() {
        let mut s = fresh();
        let g = launch(&mut s, "d");
        for id in ["a", "b", "c"] {
            s.charge("main", "w", "sc", g, 0, id, "respawn-wake", "B").unwrap();
        }
        let first = s.reserve("main", "w", "sc", g, 0, "retry", "B").unwrap();
        assert_eq!(first["allowed"], false);
        assert_eq!(first["phase"], "denied");
        s.progress("main", "w", "sc", g, 0, "B").unwrap();
        let again = s.reserve("main", "w", "sc", g, 0, "retry", "B").unwrap();
        assert_eq!(again["allowed"], false);
        assert_eq!(again["phase"], "denied");
        assert_eq!(s.reserve("main", "w", "sc", g, 0, "retry2", "B").unwrap()["allowed"], true);
    }

    #[test]
    fn d_committed_reserve_replay_is_not_a_fresh_right_to_rewrite() {
        let mut s = fresh();
        let g = launch(&mut s, "d");
        s.reserve("main", "w", "sc", g, 0, "r", "B").unwrap();
        s.commit("main", "w", "sc", g, 0, "r").unwrap();
        let replay = s.reserve("main", "w", "sc", g, 0, "r", "B").unwrap();
        assert_eq!(replay["phase"], "committed");
        assert_eq!(replay["allowed"], false);
        assert_eq!(replay["token"], "");
    }

    #[test]
    fn label_key_is_opaque_native_does_not_renormalize() {
        let mut s = fresh();
        let g = launch(&mut s, "d");
        s.charge("main", "w", "sc", g, 0, "c", "respawn-wake", "builder 1").unwrap();
        assert_eq!(s.query("main", "w", "sc", g, "builder 1").unwrap()["wake"], 1);
        assert_eq!(s.query("main", "w", "sc", g, "Builder 1").unwrap()["wake"], 0);
    }


    #[test]
    fn new1_drop_then_late_new_cannot_resurrect_a_stopped_slot() {
        let mut s = fresh();
        let g1 = gen_of(&s.new_swarm("main", "w", "sc", 0, 0, "new-1").unwrap());
        s.charge("main", "w", "sc", g1, 0, "pre", "respawn-wake", "B").unwrap();
        let revision = s.drop_swarm("main", "w", "sc", g1, 0).unwrap()["revision"].as_u64().unwrap();
        assert_ne!(revision, g1);
        assert_eq!(s.new_swarm("main", "w", "sc", 0, 0, "new-1").unwrap_err(), "stale_generation");
        assert_eq!(
            s.charge("main", "w", "sc", g1, 0, "ghost", "respawn-wake", "B").unwrap_err(),
            "unknown_swarm"
        );
        let g2 = gen_of(&s.new_swarm("main", "w", "sc", 0, revision, "restart").unwrap());
        assert!(g2 != g1);
        assert_eq!(s.query("main", "w", "sc", g2, "B").unwrap()["wake"], 0);
    }

    #[test]
    fn new1b_replacement_new_prepared_before_drop_fails_after_drop() {
        let mut s = fresh();
        let other = gen_of(&s.new_swarm("popout", "w2", "sc", 0, 0, "o").unwrap());
        s.charge("popout", "w2", "sc", other, 0, "c", "respawn-wake", "B").unwrap();
        let g1 = gen_of(&s.new_swarm("main", "w", "sc", 0, 0, "new-1").unwrap());
        let revision = s.drop_swarm("main", "w", "sc", g1, 0).unwrap()["revision"].as_u64().unwrap();
        assert_eq!(
            s.new_swarm("main", "w", "sc", 0, g1, "prepared-before-drop").unwrap_err(),
            "stale_generation"
        );
        let g2 = gen_of(&s.new_swarm("main", "w", "sc", 0, revision, "fresh-after-drop").unwrap());
        assert!(g2 != g1);
        assert_eq!(s.query("main", "w", "sc", g2, "B").unwrap()["wake"], 0);
        assert_eq!(s.query("popout", "w2", "sc", other, "B").unwrap()["wake"], 1);
    }

    #[test]
    fn new2_missing_or_mistyped_id_and_generation_are_rejected_via_dispatch() {
        assert_eq!(handle("main", "New", &json!({"workspaceId": "w", "scopeId": "sc", "windowEpoch": 0}))["code"], "invalid_request");
        assert_eq!(handle("main", "New", &json!({"workspaceId": "w", "scopeId": "sc", "windowEpoch": 0, "id": 7, "generation": "bad"}))["code"], "invalid_request");
        assert_eq!(handle("main", "New", &json!({"workspaceId": "w", "scopeId": "sc", "windowEpoch": 0, "generation": 0, "id": "ok"}))["ok"], true);
    }

    #[test]
    fn new3_same_id_with_a_changed_payload_is_rejected_not_idempotent() {
        let mut s = fresh();
        s.new_swarm("main", "w", "sc", 0, 0, "new-1").unwrap();
        assert_eq!(s.new_swarm("main", "w", "sc", 0, 0, "new-1").unwrap()["idempotent"], true);
        assert_eq!(s.new_swarm("main", "w", "different", 0, 0, "new-1").unwrap_err(), "payload_changed");
    }

    #[test]
    #[ignore]
    fn budget_bridge() {
        use std::io::{BufRead, Write};
        assert_eq!(std::env::var("SPALE_WAKE_BUDGET_BRIDGE").as_deref(), Ok("1"));
        let stdin = std::io::stdin();
        let mut stdout = std::io::stdout();
        for line in stdin.lock().lines() {
            let line = line.unwrap();
            let input: Value = serde_json::from_str(&line).unwrap();
            let window = input["window"].as_str().unwrap_or("main");
            let op = input["op"].as_str().unwrap();
            let result = if op == "ResetWindow" {
                json!({"ok": true, "windowEpoch": super::reset_for_window(window)})
            } else {
                super::handle(window, op, &input["args"])
            };
            writeln!(stdout, "BRIDGE_RESULT={}", json!({"id": input["id"], "result": result})).unwrap();
            stdout.flush().unwrap();
        }
    }
}
