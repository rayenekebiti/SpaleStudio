use sha2::{Digest, Sha256};
use std::collections::{HashMap, VecDeque};

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AgentWitness {
    pub provider: String,
    pub pid: u32,
    pub created: u64,
    pub archive: String,
}

pub const PROVIDER: &str = "claude";

pub fn witness_from(cli_id: Option<&str>, state: &str, process_id: Option<&str>, history_valid: bool, archive: Option<&str>) -> Option<AgentWitness> {
    if cli_id != Some(PROVIDER) || state != "agent" || !history_valid { return None; }
    let (pid, created) = process_id?.split_once(':')?;
    let archive = archive.filter(|a| !a.is_empty())?;
    let pid: u32 = pid.parse().ok().filter(|p| *p != 0)?;
    let created: u64 = created.parse().ok().filter(|c| *c != 0)?;
    Some(AgentWitness { provider: PROVIDER.into(), pid, created, archive: archive.into() })
}

pub fn monotonic_ms() -> i64 {
    static START: std::sync::OnceLock<std::time::Instant> = std::sync::OnceLock::new();
    START.get_or_init(std::time::Instant::now).elapsed().as_millis() as i64
}

pub trait Generations {
    fn registered_current(&self, tile: &str, archive: &str) -> bool;
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum State {
    Queued,
    Offered { at: i64 },
    SubmitResolved,
    Refused(String),
    Uncertain(String),
    Undelivered(String),
}

impl State {
    pub fn is_final(&self) -> bool { !matches!(self, State::Queued | State::Offered { .. }) }
}

#[derive(Clone, Debug)]
pub struct Entry {
    pub id: String,
    pub generation: String,
    pub from: String,
    pub text: String,
    pub sha256: String,
    pub state: State,
    pub notes: Vec<String>,
    pub notes_dropped: u32,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Offer { pub id: String, pub text: String, pub sha256: String }

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Record { pub id: String, pub generation: String, pub from: String, pub text: String, pub sha256: String }

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Outcome { SubmitResolved, Refused(String), Uncertain(String) }

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Refused {
    TypingPath,
    NotClaude,
    StaleGeneration,
    GenerationClosed,
    AlreadyBound,
    NotTheBoundRoot,
    NoHeartbeat,
    UnknownMessage,
    PayloadMismatch,
    NotOffered,
    TooLong,
    QueueFull,
    DuplicateId,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Reported { Recorded(State), LateNote }

pub const MAX_TEXT: usize = 64 * 1024;
pub const MAX_PENDING: usize = 20;
pub const MAX_FINAL: usize = 50;
pub const MAX_NOTES: usize = 4;
pub const MAX_CLOSED: usize = 32;

struct Generation { archive: String, root: Option<AgentWitness>, seq: u64, heartbeat: Option<i64> }

#[derive(Default)]
struct Tile {
    current: Option<Generation>,
    closed: VecDeque<String>,
    entries: Vec<Entry>,
}

pub struct Ledger { tiles: HashMap<String, Tile>, lease_ms: i64 }

pub const LEASE_MS: i64 = 10_000;

impl Default for Ledger {
    fn default() -> Self { Ledger::new(LEASE_MS) }
}

pub fn sha256_hex(text: &str) -> String {
    Sha256::digest(text.as_bytes()).iter().map(|b| format!("{b:02x}")).collect()
}

impl Ledger {
    pub fn new(lease_ms: i64) -> Self { Ledger { tiles: HashMap::new(), lease_ms } }

    pub fn may_type(&self, tile: &str, archive: &str, bus: &dyn Generations) -> bool {
        if !bus.registered_current(tile, archive) { return false; }
        let Some(t) = self.tiles.get(tile) else { return true };
        if t.closed.iter().any(|c| c == archive) { return false; }
        !t.current.as_ref().is_some_and(|g| g.archive == archive && g.root.is_some())
    }

    pub fn bind(&mut self, tile: &str, witness: AgentWitness, bus: &dyn Generations, now: i64) -> Result<(), Refused> {
        if witness.provider != PROVIDER { return Err(Refused::NotClaude); }
        let t = self.tiles.entry(tile.to_string()).or_default();
        if t.closed.iter().any(|c| *c == witness.archive) { return Err(Refused::GenerationClosed); }
        if !bus.registered_current(tile, &witness.archive) { return Err(Refused::StaleGeneration); }
        if t.current.as_ref().is_some_and(|g| g.archive != witness.archive) {
            close(t, "its process was replaced", now);
        }
        let g = t.current.get_or_insert_with(|| Generation { archive: witness.archive.clone(), root: None, seq: 0, heartbeat: None });
        match &g.root {
            Some(root) if *root == witness => Ok(()),
            Some(_) => Err(Refused::AlreadyBound),
            None => { g.root = Some(witness); Ok(()) }
        }
    }

    pub fn enqueue(&mut self, tile: &str, archive: &str, from: &str, text: &str, bus: &dyn Generations, now: i64) -> Result<String, Refused> {
        let seq = self.tiles.get(tile).and_then(|t| t.current.as_ref()).filter(|g| g.archive == archive).map_or(1, |g| g.seq + 1);
        let id = format!("{archive}:{seq}");
        let record = Record { id, generation: archive.into(), from: from.into(), text: text.into(), sha256: sha256_hex(text) };
        self.accept(tile, record, bus, now)
    }

    pub fn accept(&mut self, tile: &str, record: Record, bus: &dyn Generations, now: i64) -> Result<String, Refused> {
        if record.text.len() > MAX_TEXT { return Err(Refused::TooLong); }
        if record.sha256 != sha256_hex(&record.text) { return Err(Refused::PayloadMismatch); }
        let lease = self.lease_ms;
        let t = self.tiles.get_mut(tile).ok_or(Refused::TypingPath)?;
        if t.closed.iter().any(|c| *c == record.generation) { return Err(Refused::GenerationClosed); }
        if !bus.registered_current(tile, &record.generation) { return Err(Refused::StaleGeneration); }
        settle(t, lease, now);
        let g = t.current.as_mut().filter(|g| g.archive == record.generation && g.root.is_some()).ok_or(Refused::TypingPath)?;
        if t.entries.iter().any(|e| e.id == record.id) { return Err(Refused::DuplicateId); }
        let pending = t.entries.iter().filter(|e| e.generation == record.generation && !e.state.is_final()).count();
        if pending >= MAX_PENDING { return Err(Refused::QueueFull); }
        g.seq += 1;
        let id = record.id.clone();
        t.entries.push(Entry { id: record.id, generation: record.generation, from: record.from, text: record.text, sha256: record.sha256, state: State::Queued, notes: Vec::new(), notes_dropped: 0 });
        Ok(id)
    }

    pub fn is_bound(&self, tile: &str, archive: &str) -> bool {
        self.tiles.get(tile).is_some_and(|t| !t.closed.iter().any(|c| c == archive)
            && t.current.as_ref().is_some_and(|g| g.archive == archive && g.root.is_some()))
    }

    pub fn pending(&self, tile: &str, archive: &str) -> usize {
        self.tiles.get(tile).map_or(0, |t| t.entries.iter().filter(|e| e.generation == archive && !e.state.is_final()).count())
    }

    pub fn heartbeat(&mut self, tile: &str, presented: &AgentWitness, bus: &dyn Generations, now: i64) -> Result<(), Refused> {
        let lease = self.lease_ms;
        let t = root_of(&mut self.tiles, tile, presented, bus)?;
        settle(t, lease, now);
        let g = t.current.as_mut().expect("root_of checked it");
        g.heartbeat = Some(g.heartbeat.map_or(now, |h| h.max(now)));
        Ok(())
    }

    pub fn offer(&mut self, tile: &str, presented: &AgentWitness, bus: &dyn Generations, now: i64) -> Result<Option<Offer>, Refused> {
        let lease = self.lease_ms;
        let t = root_of(&mut self.tiles, tile, presented, bus)?;
        settle(t, lease, now);
        let g = t.current.as_ref().expect("root_of checked it");
        if !g.heartbeat.is_some_and(|h| now - h <= lease) { return Err(Refused::NoHeartbeat); }
        let archive = g.archive.clone();
        if t.entries.iter().any(|e| e.generation == archive && matches!(e.state, State::Offered { .. })) { return Ok(None); }
        let Some(e) = t.entries.iter_mut().find(|e| e.generation == archive && e.state == State::Queued) else { return Ok(None) };
        #[cfg(test)]
        tests::pause_in_offer();
        e.state = State::Offered { at: now };
        Ok(Some(Offer { id: e.id.clone(), text: e.text.clone(), sha256: e.sha256.clone() }))
    }

    pub fn report(&mut self, tile: &str, presented: &AgentWitness, id: &str, sha256: &str, outcome: Outcome, bus: &dyn Generations, now: i64) -> Result<Reported, Refused> {
        let lease = self.lease_ms;
        let t = root_of(&mut self.tiles, tile, presented, bus)?;
        settle(t, lease, now);
        let e = t.entries.iter_mut().find(|e| e.id == id && e.generation == presented.archive).ok_or(Refused::UnknownMessage)?;
        if e.sha256 != sha256 { return Err(Refused::PayloadMismatch); }
        let reported = match &e.state {
            State::Offered { .. } => {
                e.state = match outcome { Outcome::SubmitResolved => State::SubmitResolved, Outcome::Refused(r) => State::Refused(r), Outcome::Uncertain(r) => State::Uncertain(r) };
                Reported::Recorded(e.state.clone())
            }
            State::Uncertain(_) => { note(e, format!("late report: {outcome:?}")); Reported::LateNote }
            _ => return Err(Refused::NotOffered),
        };
        trim(t);
        Ok(reported)
    }

    pub fn expire(&mut self, now: i64) -> Vec<(String, String)> {
        let lease = self.lease_ms;
        let mut out = Vec::new();
        for (tile, t) in self.tiles.iter_mut() {
            for id in settle(t, lease, now) { out.push((tile.clone(), id)); }
        }
        out
    }

    pub fn end_generation(&mut self, tile: &str, archive: &str, now: i64) -> Vec<Entry> {
        let Some(t) = self.tiles.get_mut(tile) else { return Vec::new() };
        if !t.current.as_ref().is_some_and(|g| g.archive == archive) {
            if !t.closed.iter().any(|c| c == archive) { tombstone(t, archive); }
            return Vec::new();
        }
        close(t, "its process ended", now);
        t.entries.iter().filter(|e| e.generation == archive).cloned().collect()
    }

    pub fn generation_began(&mut self, tile: &str, archive: &str, now: i64) {
        if let Some(t) = self.tiles.get_mut(tile) {
            if t.current.as_ref().is_some_and(|g| g.archive != archive) { close(t, "its process was replaced", now); }
        }
    }

    pub fn entry(&self, tile: &str, id: &str) -> Option<Entry> {
        self.tiles.get(tile).and_then(|t| t.entries.iter().find(|e| e.id == id).cloned())
    }

    #[cfg(test)]
    pub(crate) fn set_lease(&mut self, ms: i64) -> i64 { std::mem::replace(&mut self.lease_ms, ms) }
    #[cfg(test)]
    pub(crate) fn records(&self, tile: &str) -> usize { self.tiles.get(tile).map_or(0, |t| t.entries.len()) }
    #[cfg(test)]
    pub(crate) fn tombstones(&self, tile: &str) -> usize { self.tiles.get(tile).map_or(0, |t| t.closed.len()) }
}

fn settle(t: &mut Tile, lease: i64, now: i64) -> Vec<String> {
    let Some(g) = t.current.as_ref() else { return Vec::new() };
    if g.heartbeat.is_some_and(|h| now - h <= lease) { return Vec::new(); }
    let archive = g.archive.clone();
    let mut settled = Vec::new();
    for e in t.entries.iter_mut().filter(|e| e.generation == archive && matches!(e.state, State::Offered { .. })) {
        e.state = State::Uncertain("the main conversation's inbox stopped answering".into());
        e.text = String::new();
        settled.push(e.id.clone());
    }
    if !settled.is_empty() { trim(t); }
    settled
}

fn close(t: &mut Tile, why: &str, _now: i64) {
    let Some(g) = t.current.take() else { return };
    for e in t.entries.iter_mut().filter(|e| e.generation == g.archive) {
        match e.state {
            State::Offered { .. } => e.state = State::Uncertain(format!("{why} while it was offered")),
            State::Queued => e.state = State::Undelivered(format!("{why} before it was offered")),
            _ => {}
        }
        e.text = String::new();
    }
    tombstone(t, &g.archive);
    trim(t);
}

fn tombstone(t: &mut Tile, archive: &str) {
    t.closed.push_back(archive.to_string());
    while t.closed.len() > MAX_CLOSED { t.closed.pop_front(); }
}

fn note(e: &mut Entry, text: String) {
    if e.notes.len() < MAX_NOTES { e.notes.push(text); } else { e.notes_dropped += 1; }
}

fn trim(t: &mut Tile) {
    for e in t.entries.iter_mut().filter(|e| e.state.is_final()) { if !e.text.is_empty() { e.text = String::new(); } }
    let finals = t.entries.iter().filter(|e| e.state.is_final()).count();
    let mut drop = finals.saturating_sub(MAX_FINAL);
    t.entries.retain(|e| { if drop > 0 && e.state.is_final() { drop -= 1; false } else { true } });
}

fn root_of<'a>(tiles: &'a mut HashMap<String, Tile>, tile: &str, presented: &AgentWitness, bus: &dyn Generations) -> Result<&'a mut Tile, Refused> {
    if presented.provider != PROVIDER { return Err(Refused::NotClaude); }
    let t = tiles.get_mut(tile).ok_or(Refused::TypingPath)?;
    if t.closed.iter().any(|c| *c == presented.archive) { return Err(Refused::GenerationClosed); }
    if !bus.registered_current(tile, &presented.archive) { return Err(Refused::StaleGeneration); }
    let g = t.current.as_ref().filter(|g| g.archive == presented.archive).ok_or(Refused::StaleGeneration)?;
    match &g.root {
        None => Err(Refused::TypingPath),
        Some(root) if root == presented => Ok(t),
        Some(_) => Err(Refused::NotTheBoundRoot),
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use std::cell::RefCell;

    thread_local! { static PAUSE: RefCell<Option<Box<dyn Fn()>>> = const { RefCell::new(None) }; }
    pub(crate) fn pause_in_offer() { PAUSE.with(|p| if let Some(f) = p.borrow().as_ref() { f() }); }
    pub(crate) fn set_offer_pause(f: Option<Box<dyn Fn()>>) { PAUSE.with(|p| *p.borrow_mut() = f); }

    const LEASE: i64 = 100;
    fn witness(pid: u32, created: u64, archive: &str) -> AgentWitness {
        AgentWitness { provider: PROVIDER.into(), pid, created, archive: archive.into() }
    }
    struct Bus(RefCell<HashMap<String, String>>);
    impl Bus {
        fn new(pairs: &[(&str, &str)]) -> Self { Bus(RefCell::new(pairs.iter().map(|(t, a)| (t.to_string(), a.to_string())).collect())) }
        fn set(&self, tile: &str, archive: &str) { self.0.borrow_mut().insert(tile.into(), archive.into()); }
        fn unregister(&self, tile: &str) { self.0.borrow_mut().remove(tile); }
    }
    impl Generations for Bus {
        fn registered_current(&self, tile: &str, archive: &str) -> bool { self.0.borrow().get(tile).is_some_and(|a| a == archive) }
    }
    fn bound(bus: &Bus) -> (Ledger, AgentWitness) {
        let mut ledger = Ledger::new(LEASE);
        let root = witness(4242, 133_000_000_000, "gen-1");
        ledger.bind("t1", root.clone(), bus, 0).unwrap();
        (ledger, root)
    }

    #[test]
    fn a_witness_only_for_a_claude_agent_with_a_parsed_pid_and_creation_time() {
        assert_eq!(witness_from(Some("claude"), "agent", Some("4242:133000000000"), true, Some("gen-1")), Some(witness(4242, 133_000_000_000, "gen-1")));
        assert_eq!(witness_from(Some("codex"), "agent", Some("4242:1"), true, Some("gen-1")), None, "another provider");
        assert_eq!(witness_from(None, "agent", Some("4242:1"), true, Some("gen-1")), None, "no provider");
        assert_eq!(witness_from(Some("claude"), "shell", Some("4242:1"), true, Some("gen-1")), None, "not an agent state");
        assert_eq!(witness_from(Some("claude"), "agent", Some("4242:1"), false, Some("gen-1")), None, "invalid history");
        for bad in ["4242", "x:1", "4242:y", "0:5", "5:0", ":", ""] {
            assert_eq!(witness_from(Some("claude"), "agent", Some(bad), true, Some("gen-1")), None, "{bad}");
        }
        assert_eq!(witness_from(Some("claude"), "agent", Some("4242:1"), true, None), None, "no archive");
        assert_eq!(witness_from(Some("claude"), "agent", Some("4242:1"), true, Some("")), None, "empty archive");
    }

    #[test]
    fn transport_is_typing_until_bound_and_never_again_for_that_generation_even_after_it_ends() {
        let bus = Bus::new(&[("t1", "gen-1")]);
        let mut ledger = Ledger::new(LEASE);
        assert!(ledger.may_type("t1", "gen-1", &bus));
        assert_eq!(ledger.enqueue("t1", "gen-1", "Nell", "hi", &bus, 0), Err(Refused::TypingPath), "the caller types it");
        let root = witness(4242, 1, "gen-1");
        ledger.bind("t1", root.clone(), &bus, 0).unwrap();
        assert!(!ledger.may_type("t1", "gen-1", &bus));
        ledger.heartbeat("t1", &root, &bus, 0).unwrap();
        ledger.expire(LEASE * 10);
        assert!(!ledger.may_type("t1", "gen-1", &bus), "a silent mod does not send messages back to typing");
        ledger.end_generation("t1", "gen-1", LEASE * 11);
        assert!(!ledger.may_type("t1", "gen-1", &bus), "an ended bound generation never types again");
        assert!(!ledger.may_type("t1", "gen-2", &bus), "not current yet");
        bus.set("t1", "gen-2");
        assert!(ledger.may_type("t1", "gen-2", &bus));
        assert!(!ledger.may_type("t1", "gen-1", &bus));
        bus.unregister("t1");
        assert!(!ledger.may_type("t1", "gen-2", &bus), "unregistered: no typing");
    }

    #[test]
    fn an_old_generation_never_types_again_after_its_tombstone_is_evicted() {
        let bus = Bus::new(&[("t1", "g1")]);
        let mut ledger = Ledger::new(LEASE);
        ledger.bind("t1", witness(42, 1, "g1"), &bus, 0).unwrap();
        for i in 2..(MAX_CLOSED + 5) {
            let archive = format!("g{i}");
            bus.set("t1", &archive);
            ledger.generation_began("t1", &archive, i as i64);
            ledger.bind("t1", witness(42, 1, &archive), &bus, i as i64).unwrap();
        }
        assert!(ledger.tombstones("t1") <= MAX_CLOSED);
        assert!(!ledger.may_type("t1", "g1", &bus), "g1 is no longer the current registered archive");
    }

    #[test]
    fn a_closed_generation_is_final_late_bind_heartbeat_offer_enqueue_are_refused_a_new_one_is_not() {
        let bus = Bus::new(&[("t1", "gen-1")]);
        let (mut ledger, root) = bound(&bus);
        ledger.end_generation("t1", "gen-1", 1);
        let mut other = root.clone();
        other.pid += 1;
        assert_eq!(ledger.bind("t1", other, &bus, 2), Err(Refused::GenerationClosed));
        assert_eq!(ledger.bind("t1", root.clone(), &bus, 2), Err(Refused::GenerationClosed), "not even the same root");
        assert_eq!(ledger.heartbeat("t1", &root, &bus, 2), Err(Refused::GenerationClosed));
        assert_eq!(ledger.offer("t1", &root, &bus, 2), Err(Refused::GenerationClosed));
        assert_eq!(ledger.enqueue("t1", "gen-1", "Nell", "late", &bus, 2), Err(Refused::GenerationClosed));
        bus.set("t1", "gen-2");
        let next = witness(5151, 2, "gen-2");
        ledger.bind("t1", next.clone(), &bus, 3).unwrap();
        ledger.heartbeat("t1", &next, &bus, 3).unwrap();
        let id = ledger.enqueue("t1", "gen-2", "Nell", "for gen-2", &bus, 3).unwrap();
        assert_eq!(id, "gen-2:1");
        assert_eq!(ledger.offer("t1", &next, &bus, 3).unwrap().unwrap().id, id);
    }

    #[test]
    fn one_root_per_generation_claude_only_registered_and_current() {
        let bus = Bus::new(&[("t1", "gen-1")]);
        let mut ledger = Ledger::new(LEASE);
        let mut codex = witness(1, 1, "gen-1");
        codex.provider = "codex".into();
        assert_eq!(ledger.bind("t1", codex, &bus, 0), Err(Refused::NotClaude));
        assert_eq!(ledger.bind("t1", witness(1, 1, "gen-0"), &bus, 0), Err(Refused::StaleGeneration));
        ledger.bind("t1", witness(1, 1, "gen-1"), &bus, 0).unwrap();
        ledger.bind("t1", witness(1, 1, "gen-1"), &bus, 0).unwrap();
        assert_eq!(ledger.bind("t1", witness(2, 1, "gen-1"), &bus, 0), Err(Refused::AlreadyBound), "a nested or other process");
        assert_eq!(ledger.bind("t1", witness(1, 2, "gen-1"), &bus, 0), Err(Refused::AlreadyBound), "same pid, another process");
        bus.unregister("t1");
        assert_eq!(ledger.heartbeat("t1", &witness(1, 1, "gen-1"), &bus, 0), Err(Refused::StaleGeneration));
    }

    #[test]
    fn messages_are_immutable_named_by_their_generation_and_keep_no_text_once_final() {
        let bus = Bus::new(&[("t1", "gen-1")]);
        let (mut ledger, root) = bound(&bus);
        let id = ledger.enqueue("t1", "gen-1", "Nell", "exact text\nwith a line", &bus, 0).unwrap();
        assert_eq!(id, "gen-1:1");
        let e = ledger.entry("t1", &id).unwrap();
        assert_eq!(e.sha256, sha256_hex("exact text\nwith a line"));
        ledger.heartbeat("t1", &root, &bus, 0).unwrap();
        let offer = ledger.offer("t1", &root, &bus, 0).unwrap().unwrap();
        assert_eq!(offer, Offer { id: id.clone(), text: e.text.clone(), sha256: e.sha256.clone() });
        assert_eq!(ledger.report("t1", &root, &id, &sha256_hex("other text"), Outcome::SubmitResolved, &bus, 1), Err(Refused::PayloadMismatch));
        ledger.report("t1", &root, &id, &e.sha256, Outcome::SubmitResolved, &bus, 1).unwrap();
        let done = ledger.entry("t1", &id).unwrap();
        assert_eq!(done.text, "", "a finished message keeps its hash, not its text");
        assert_eq!(done.sha256, e.sha256);
        assert_eq!(ledger.enqueue("t1", "gen-1", "Nell", &"x".repeat(MAX_TEXT + 1), &bus, 1), Err(Refused::TooLong));
    }

    #[test]
    fn one_offer_at_a_time_each_offered_once_in_order() {
        let bus = Bus::new(&[("t1", "gen-1")]);
        let (mut ledger, root) = bound(&bus);
        let a = ledger.enqueue("t1", "gen-1", "Nell", "first", &bus, 0).unwrap();
        let b = ledger.enqueue("t1", "gen-1", "Nell", "second", &bus, 0).unwrap();
        ledger.heartbeat("t1", &root, &bus, 0).unwrap();
        assert_eq!(ledger.offer("t1", &root, &bus, 1).unwrap().unwrap().id, a);
        assert_eq!(ledger.offer("t1", &root, &bus, 2).unwrap(), None, "a is still offered: nothing else");
        assert_eq!(ledger.report("t1", &root, &a, &sha256_hex("first"), Outcome::SubmitResolved, &bus, 3), Ok(Reported::Recorded(State::SubmitResolved)));
        assert_eq!(ledger.offer("t1", &root, &bus, 3).unwrap().unwrap().id, b);
        assert_eq!(ledger.report("t1", &root, &b, &sha256_hex("second"), Outcome::Refused("a hook dropped it".into()), &bus, 4), Ok(Reported::Recorded(State::Refused("a hook dropped it".into()))));
        assert_eq!(ledger.offer("t1", &root, &bus, 4).unwrap(), None, "nothing is offered twice");
        assert_eq!(ledger.report("t1", &root, &a, &sha256_hex("first"), Outcome::SubmitResolved, &bus, 5), Err(Refused::NotOffered));
    }

    #[test]
    fn a_heartbeat_after_the_lease_ran_out_cannot_revive_the_offer_and_its_report_is_late() {
        let bus = Bus::new(&[("t1", "gen-1")]);
        let (mut ledger, root) = bound(&bus);
        let id = ledger.enqueue("t1", "gen-1", "sender", "one", &bus, 0).unwrap();
        ledger.heartbeat("t1", &root, &bus, 0).unwrap();
        ledger.offer("t1", &root, &bus, 1).unwrap();
        ledger.heartbeat("t1", &root, &bus, 101).unwrap();
        ledger.expire(101);
        assert!(matches!(ledger.entry("t1", &id).unwrap().state, State::Uncertain(_)), "the heartbeat settled the old lease first");
        assert_eq!(ledger.report("t1", &root, &id, &sha256_hex("one"), Outcome::SubmitResolved, &bus, 102), Ok(Reported::LateNote));
    }

    #[test]
    fn lease_boundaries_and_reordered_times() {
        let bus = Bus::new(&[("t1", "gen-1")]);
        let (mut ledger, root) = bound(&bus);
        let a = ledger.enqueue("t1", "gen-1", "Nell", "a", &bus, 0).unwrap();
        ledger.heartbeat("t1", &root, &bus, 0).unwrap();
        ledger.offer("t1", &root, &bus, 0).unwrap();
        ledger.heartbeat("t1", &root, &bus, LEASE).unwrap();
        assert!(matches!(ledger.entry("t1", &a).unwrap().state, State::Offered { .. }));
        ledger.heartbeat("t1", &root, &bus, 10).unwrap();
        assert!(ledger.expire(2 * LEASE).is_empty());
        assert_eq!(ledger.report("t1", &root, &a, &sha256_hex("a"), Outcome::SubmitResolved, &bus, 2 * LEASE + 1), Ok(Reported::LateNote));
        assert!(matches!(ledger.entry("t1", &a).unwrap().state, State::Uncertain(_)));
    }

    #[test]
    fn a_lease_that_runs_out_leaves_the_rest_queued_and_never_reoffers_the_uncertain_one() {
        let bus = Bus::new(&[("t1", "gen-1")]);
        let (mut ledger, root) = bound(&bus);
        let a = ledger.enqueue("t1", "gen-1", "Nell", "in flight", &bus, 0).unwrap();
        let b = ledger.enqueue("t1", "gen-1", "Nell", "behind it", &bus, 0).unwrap();
        ledger.heartbeat("t1", &root, &bus, 0).unwrap();
        assert_eq!(ledger.offer("t1", &root, &bus, 0).unwrap().unwrap().id, a);
        for t in 1..5 { ledger.heartbeat("t1", &root, &bus, t * 50).unwrap(); assert!(ledger.expire(t * 50).is_empty()); }
        assert_eq!(ledger.expire(200 + LEASE + 1), vec![("t1".to_string(), a.clone())]);
        assert_eq!(ledger.entry("t1", &b).unwrap().state, State::Queued);
        assert_eq!(ledger.offer("t1", &root, &bus, 400), Err(Refused::NoHeartbeat));
        ledger.heartbeat("t1", &root, &bus, 400).unwrap();
        assert_eq!(ledger.offer("t1", &root, &bus, 400).unwrap().unwrap().id, b);
        assert!(matches!(ledger.entry("t1", &a).unwrap().state, State::Uncertain(_)));
    }

    #[test]
    fn a_generation_that_ends_leaves_offered_uncertain_and_queued_undelivered() {
        let bus = Bus::new(&[("t1", "gen-1")]);
        let (mut ledger, root) = bound(&bus);
        let a = ledger.enqueue("t1", "gen-1", "Nell", "offered", &bus, 0).unwrap();
        let b = ledger.enqueue("t1", "gen-1", "Nell", "queued", &bus, 0).unwrap();
        ledger.heartbeat("t1", &root, &bus, 0).unwrap();
        ledger.offer("t1", &root, &bus, 0).unwrap();
        let ended = ledger.end_generation("t1", "gen-1", 1);
        assert!(matches!(ended.iter().find(|e| e.id == a).unwrap().state, State::Uncertain(_)));
        assert!(matches!(ended.iter().find(|e| e.id == b).unwrap().state, State::Undelivered(_)));
        assert!(ended.iter().all(|e| e.text.is_empty()));
    }

    #[test]
    fn a_new_generation_closes_the_old_one_through_the_bus_hook_or_a_bind() {
        let bus = Bus::new(&[("t1", "gen-1")]);
        let (mut ledger, root) = bound(&bus);
        let a = ledger.enqueue("t1", "gen-1", "Nell", "offered", &bus, 0).unwrap();
        ledger.heartbeat("t1", &root, &bus, 0).unwrap();
        ledger.offer("t1", &root, &bus, 0).unwrap();
        bus.set("t1", "gen-2");
        ledger.generation_began("t1", "gen-2", 1);
        assert!(matches!(ledger.entry("t1", &a).unwrap().state, State::Uncertain(_)));
        assert_eq!(ledger.bind("t1", root, &bus, 2), Err(Refused::GenerationClosed));
    }

    #[test]
    fn bounded_pending_history_notes_and_tombstones_without_dropping_pending_or_reusing_ids() {
        let bus = Bus::new(&[("t1", "gen-1")]);
        let (mut ledger, root) = bound(&bus);
        let ids: Vec<_> = (0..MAX_PENDING).map(|i| ledger.enqueue("t1", "gen-1", "Nell", &format!("m{i}"), &bus, 0).unwrap()).collect();
        assert_eq!(ledger.enqueue("t1", "gen-1", "Nell", "one too many", &bus, 0), Err(Refused::QueueFull));
        assert_eq!(ledger.records("t1"), MAX_PENDING);
        let mut last = String::new();
        let mut now = 0;
        for round in 0..(MAX_FINAL + 30) {
            ledger.heartbeat("t1", &root, &bus, now).unwrap();
            let offer = ledger.offer("t1", &root, &bus, now).unwrap().unwrap();
            ledger.report("t1", &root, &offer.id, &offer.sha256, Outcome::SubmitResolved, &bus, now).unwrap();
            last = ledger.enqueue("t1", "gen-1", "Nell", &format!("r{round}"), &bus, now).unwrap();
            now += 1;
        }
        assert!(ledger.records("t1") <= MAX_FINAL + MAX_PENDING);
        assert_eq!(last, format!("gen-1:{}", MAX_PENDING + MAX_FINAL + 30), "ids are never reused");
        assert!(ledger.entry("t1", &ids[0]).is_none(), "the oldest finished record was dropped");
        assert_eq!(ledger.enqueue("t1", "gen-1", "Nell", "one more", &bus, now), Err(Refused::QueueFull));
        for g in 2..(MAX_CLOSED as u32 + 10) {
            let archive = format!("gen-{g}");
            bus.set("t1", &archive);
            ledger.bind("t1", witness(9000 + g, 1, &archive), &bus, now).unwrap();
        }
        assert!(ledger.tombstones("t1") <= MAX_CLOSED);
    }

    #[test]
    fn notes_on_a_late_message_are_capped() {
        let bus = Bus::new(&[("t1", "gen-1")]);
        let (mut ledger, root) = bound(&bus);
        let a = ledger.enqueue("t1", "gen-1", "Nell", "a", &bus, 0).unwrap();
        ledger.heartbeat("t1", &root, &bus, 0).unwrap();
        ledger.offer("t1", &root, &bus, 0).unwrap();
        ledger.heartbeat("t1", &root, &bus, LEASE + 1).unwrap();
        for _ in 0..10 { assert_eq!(ledger.report("t1", &root, &a, &sha256_hex("a"), Outcome::SubmitResolved, &bus, LEASE + 2), Ok(Reported::LateNote)); }
        let e = ledger.entry("t1", &a).unwrap();
        assert_eq!(e.notes.len(), MAX_NOTES);
        assert_eq!(e.notes_dropped, 10 - MAX_NOTES as u32);
    }

    #[test]
    fn the_default_ledger_has_the_contract_lease() {
        assert_eq!(Ledger::default().lease_ms, LEASE_MS);
    }

    #[test]
    fn the_accessor_refreshes_with_no_bus_lock_held_and_knows_no_unknown_terminal() {
        let terminals = crate::term::Terminals::for_component_test();
        assert_eq!(terminals.verified_agent_process("absent"), None);
    }
}
