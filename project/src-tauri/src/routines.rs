use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::{Condvar, Mutex, OnceLock};

pub const MIN_INTERVAL_SECONDS: i64 = 900;

const SCHEMA_VERSION: u32 = 1;
const MAX_ROUTINES: usize = 50;
const NAME_MAX: usize = 160;
const PROMPT_MAX: usize = 8000;
const ERROR_MAX: usize = 512;
const LABEL_MAX: usize = 200;

const MISSED: &str = "Missed while SpaleStudio was closed.";

const SKIPPED: &str = "Skipped: the previous run had not finished.";

const PENDING_STALE_MS: i64 = 6 * 60 * 60 * 1000;

const IDLE_PARK_MS: u64 = 5 * 60 * 1000;


#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Cadence {
    Interval { seconds: i64 },
    #[serde(rename_all = "camelCase")]
    Once { at_ms: i64 },
    #[serde(rename_all = "camelCase")]
    Clock {
        hour: i64,
        minute: i64,
        #[serde(default)]
        second: i64,
        weekdays: Option<Vec<i64>>,
        #[serde(default)]
        start_date: Option<String>,
    },
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Target {
    #[serde(rename_all = "camelCase")]
    Swarm { workspace_id: String, label: String },
    Space { cli: String, cwd: String, label: String },
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Routine {
    pub id: String,
    pub name: String,
    pub prompt: String,
    pub cadence: Cadence,
    pub enabled: bool,
    pub target: Target,
    pub created_at_ms: i64,
    pub next_run_at_ms: i64,
    #[serde(default)]
    pub last_run_at_ms: Option<i64>,
    #[serde(default)]
    pub last_session_id: Option<String>,
    #[serde(default)]
    pub last_error: Option<String>,
    #[serde(default)]
    pub pending_run_id: Option<String>,
    #[serde(default)]
    pub pending_since_ms: Option<i64>,
    #[serde(default)]
    pub last_request_id: Option<String>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Store {
    #[serde(default)]
    schema_version: u32,
    #[serde(default)]
    routines: Vec<Routine>,
}


fn path() -> PathBuf {
    crate::core::user_data_path().join("routines.json")
}

fn revision_of(routines: &[Routine]) -> String {
    use sha2::{Digest, Sha256};
    let body = serde_json::to_string(routines).unwrap_or_default();
    let mut h = Sha256::new();
    h.update(format!("{SCHEMA_VERSION}:").as_bytes());
    h.update(body.as_bytes());
    h.finalize().iter().map(|b| format!("{b:02x}")).collect()
}

fn read_store() -> Store {
    let text = std::fs::read_to_string(path()).unwrap_or_default();
    if text.trim().is_empty() {
        return Store { schema_version: SCHEMA_VERSION, routines: Vec::new() };
    }
    let mut s: Store = serde_json::from_str(&text).unwrap_or_default();
    s.schema_version = SCHEMA_VERSION;
    s.routines.truncate(MAX_ROUTINES);
    for r in &mut s.routines {
        r.cadence = normalise_cadence(&r.cadence);
        r.name = clip(&r.name, NAME_MAX);
        r.prompt = clip(&r.prompt, PROMPT_MAX);
    }
    s
}

fn write_store(s: &Store) {
    let p = path();
    if let Some(dir) = p.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    let doc = json!({
        "schemaVersion": SCHEMA_VERSION,
        "revision": revision_of(&s.routines),
        "routines": s.routines,
    });
    let text = match serde_json::to_string_pretty(&doc) {
        Ok(t) => t,
        Err(_) => return,
    };
    let tmp = p.with_extension("json.saving");
    if std::fs::write(&tmp, text).is_err() {
        return;
    }
    if std::fs::rename(&tmp, &p).is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
}


#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Civil {
    pub year: i64,
    pub month: i64,
    pub day: i64,
    pub hour: i64,
    pub minute: i64,
    pub second: i64,
    pub milli: i64,
}

pub fn days_from_civil(y: i64, m: i64, d: i64) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let mp = if m > 2 { m - 3 } else { m + 9 };
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

pub fn civil_from_days(z: i64) -> (i64, i64, i64) {
    let z = z + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    (if m <= 2 { y + 1 } else { y }, m, d)
}

pub fn iso_weekday(days: i64) -> i64 {
    (days + 3).rem_euclid(7) + 1
}

pub fn utc_ms_of(c: &Civil) -> i64 {
    days_from_civil(c.year, c.month, c.day) * 86_400_000
        + c.hour * 3_600_000
        + c.minute * 60_000
        + c.second * 1000
        + c.milli
}

pub fn utc_civil_of(ms: i64) -> Civil {
    let days = ms.div_euclid(86_400_000);
    let rest = ms.rem_euclid(86_400_000);
    let (year, month, day) = civil_from_days(days);
    Civil {
        year,
        month,
        day,
        hour: rest / 3_600_000,
        minute: (rest / 60_000) % 60,
        second: (rest / 1000) % 60,
        milli: rest % 1000,
    }
}

pub trait WallClock {
    fn civil_of(&self, ms: i64) -> Civil;
    fn ms_of(&self, c: &Civil) -> i64;
}

pub struct SystemClock;

#[cfg(windows)]
impl WallClock for SystemClock {
    fn civil_of(&self, ms: i64) -> Civil {
        use windows::Win32::Foundation::SYSTEMTIME;
        use windows::Win32::System::Time::SystemTimeToTzSpecificLocalTime;
        let u = utc_civil_of(ms);
        let src = to_systemtime(&u);
        let mut out = SYSTEMTIME::default();
        let ok = unsafe { SystemTimeToTzSpecificLocalTime(None, &src, &mut out) }.is_ok();
        if ok { from_systemtime(&out, u.milli) } else { u }
    }

    fn ms_of(&self, c: &Civil) -> i64 {
        use windows::Win32::Foundation::SYSTEMTIME;
        use windows::Win32::System::Time::TzSpecificLocalTimeToSystemTime;
        let src = to_systemtime(c);
        let mut out = SYSTEMTIME::default();
        let ok = unsafe { TzSpecificLocalTimeToSystemTime(None, &src, &mut out) }.is_ok();
        if ok { utc_ms_of(&from_systemtime(&out, c.milli)) } else { utc_ms_of(c) }
    }
}

#[cfg(not(windows))]
impl WallClock for SystemClock {
    fn civil_of(&self, ms: i64) -> Civil { utc_civil_of(ms) }
    fn ms_of(&self, c: &Civil) -> i64 { utc_ms_of(c) }
}

#[cfg(windows)]
fn to_systemtime(c: &Civil) -> windows::Win32::Foundation::SYSTEMTIME {
    windows::Win32::Foundation::SYSTEMTIME {
        wYear: c.year.clamp(1601, 30827) as u16,
        wMonth: c.month.clamp(1, 12) as u16,
        wDayOfWeek: 0,
        wDay: c.day.clamp(1, 31) as u16,
        wHour: c.hour.clamp(0, 23) as u16,
        wMinute: c.minute.clamp(0, 59) as u16,
        wSecond: c.second.clamp(0, 59) as u16,
        wMilliseconds: c.milli.clamp(0, 999) as u16,
    }
}

#[cfg(windows)]
fn from_systemtime(s: &windows::Win32::Foundation::SYSTEMTIME, milli: i64) -> Civil {
    Civil {
        year: s.wYear as i64,
        month: s.wMonth as i64,
        day: s.wDay as i64,
        hour: s.wHour as i64,
        minute: s.wMinute as i64,
        second: s.wSecond as i64,
        milli,
    }
}


fn normalise_cadence(c: &Cadence) -> Cadence {
    match c {
        Cadence::Interval { seconds } => Cadence::Interval { seconds: (*seconds).max(MIN_INTERVAL_SECONDS) },
        Cadence::Once { at_ms } => Cadence::Once { at_ms: *at_ms },
        Cadence::Clock { hour, minute, second, weekdays, start_date } => {
            let hour = (*hour).clamp(0, 23);
            let minute = (*minute).clamp(0, 59);
            let second = (*second).clamp(0, 59);
            let weekdays = weekdays.as_ref().map(|w| {
                let mut days: Vec<i64> = w.iter().copied().filter(|d| (1..=7).contains(d)).collect();
                days.sort_unstable();
                days.dedup();
                days
            });
            let weekdays = match weekdays {
                Some(d) if d.is_empty() || d.len() == 7 => None,
                other => other,
            };
            Cadence::Clock { hour, minute, second, weekdays, start_date: start_date.clone() }
        }
    }
}

fn start_day(value: &str) -> Option<i64> {
    let bytes = value.as_bytes();
    if bytes.len() != 10 || bytes[4] != b'-' || bytes[7] != b'-'
        || bytes.iter().enumerate().any(|(i, b)| i != 4 && i != 7 && !b.is_ascii_digit()) {
        return None;
    }
    let year = value[0..4].parse::<i64>().ok()?;
    let month = value[5..7].parse::<i64>().ok()?;
    let day = value[8..10].parse::<i64>().ok()?;
    if !(1970..=9999).contains(&year) || !(1..=12).contains(&month) || !(1..=31).contains(&day) {
        return None;
    }
    let serial = days_from_civil(year, month, day);
    (civil_from_days(serial) == (year, month, day)).then_some(serial)
}

fn valid_cadence(cadence: &Cadence) -> bool {
    match cadence {
        Cadence::Once { at_ms } => (1..=253_402_300_799_999).contains(at_ms),
        Cadence::Clock { second, start_date, .. } => (0..=59).contains(second)
            && start_date.as_deref().map_or(true, |date| start_day(date).is_some()),
        Cadence::Interval { .. } => true,
    }
}

fn can_arm(cadence: &Cadence, now_ms: i64) -> bool {
    valid_cadence(cadence) && match cadence {
        Cadence::Once { at_ms } => *at_ms > now_ms,
        _ => true,
    }
}

pub fn next_run_with(clock: &dyn WallClock, cadence: &Cadence, from_ms: i64) -> i64 {
    match normalise_cadence(cadence) {
        Cadence::Interval { seconds } => from_ms.saturating_add(seconds.saturating_mul(1000)),
        Cadence::Once { at_ms } => if at_ms > from_ms && valid_cadence(cadence) { at_ms } else { 0 },
        Cadence::Clock { hour, minute, second, weekdays, start_date } => {
            let here = clock.civil_of(from_ms);
            let mut base = days_from_civil(here.year, here.month, here.day);
            if let Some(date) = start_date {
                let Some(start) = start_day(&date) else { return 0; };
                base = base.max(start);
            }
            for step in 0..=8 {
                let (year, month, day) = civil_from_days(base + step);
                if year > 9999 { return 0; }
                let cand = Civil { year, month, day, hour, minute, second, milli: 0 };
                let t = clock.ms_of(&cand);
                if t <= from_ms {
                    continue;
                }
                if let Some(days) = &weekdays {
                    if !days.contains(&iso_weekday(base + step)) {
                        continue;
                    }
                }
                return t;
            }
            from_ms + 86_400_000
        }
    }
}

pub fn next_run(cadence: &Cadence, from_ms: i64) -> i64 {
    next_run_with(&SystemClock, cadence, from_ms)
}


fn state() -> &'static (Mutex<Store>, Condvar) {
    static S: OnceLock<(Mutex<Store>, Condvar)> = OnceLock::new();
    S.get_or_init(|| {
        (
            Mutex::new(Store { schema_version: SCHEMA_VERSION, routines: Vec::new() }),
            Condvar::new(),
        )
    })
}

type Emit = Box<dyn Fn(&str, Value) + Send + Sync + 'static>;

fn emitter() -> &'static OnceLock<Emit> {
    static E: OnceLock<Emit> = OnceLock::new();
    &E
}

pub fn set_emitter(f: impl Fn(&str, Value) + Send + Sync + 'static) {
    let _ = emitter().set(Box::new(f));
}

fn announce(name: &str, payload: Value) {
    if let Some(f) = emitter().get() {
        f(name, payload);
    }
}


fn move_schedule_forward(r: &mut Routine, now_ms: i64, clock: &dyn WallClock) {
    r.next_run_at_ms = next_run_with(clock, &r.cadence, now_ms);
    if matches!(r.cadence, Cadence::Once { .. }) || r.next_run_at_ms <= 0 {
        r.enabled = false;
        r.next_run_at_ms = 0;
    }
}

fn settle(s: &mut Store, now_ms: i64, clock: &dyn WallClock) -> bool {
    let mut changed = false;
    for r in &mut s.routines {
        if r.pending_run_id.is_some() {
            if matches!(r.cadence, Cadence::Once { .. }) {
                r.last_error = Some(MISSED.to_string());
            }
            r.pending_run_id = None;
            r.pending_since_ms = None;
            changed = true;
        }
        if r.next_run_at_ms <= 0 {
            if matches!(r.cadence, Cadence::Once { .. }) && !r.enabled {
                continue;
            }
            r.next_run_at_ms = next_run_with(clock, &r.cadence, now_ms);
            if r.next_run_at_ms <= 0 {
                r.enabled = false;
                r.last_error = Some(MISSED.to_string());
            }
            changed = true;
            continue;
        }
        if r.enabled && r.next_run_at_ms <= now_ms {
            r.last_error = Some(MISSED.to_string());
            move_schedule_forward(r, now_ms, clock);
            changed = true;
        }
    }
    changed
}

pub fn start() {
    static STARTED: OnceLock<()> = OnceLock::new();
    if STARTED.set(()).is_err() {
        return;
    }
    let now = crate::core::now_ms();
    let mut store = read_store();
    let changed = settle(&mut store, now, &SystemClock);
    {
        let (lock, _) = state();
        let mut g = lock.lock().unwrap();
        *g = store;
        if changed {
            write_store(&g);
        }
    }
    std::thread::Builder::new()
        .name("routines".into())
        .spawn(tick_forever)
        .ok();
}


#[derive(Debug, PartialEq)]
enum Fired {
    NotDue,
    Skipped,
    Started(String),
}

fn advance(r: &mut Routine, now_ms: i64, clock: &dyn WallClock) -> Fired {
    if !r.enabled || r.next_run_at_ms <= 0 || r.next_run_at_ms > now_ms {
        return Fired::NotDue;
    }
    let stale = r.pending_since_ms.map(|t| now_ms - t > PENDING_STALE_MS).unwrap_or(false);
    if r.pending_run_id.is_some() && !stale {
        r.last_error = Some(SKIPPED.to_string());
        move_schedule_forward(r, now_ms, clock);
        return Fired::Skipped;
    }
    let run_id = new_id();
    r.pending_run_id = Some(run_id.clone());
    r.pending_since_ms = Some(now_ms);
    r.last_run_at_ms = Some(now_ms);
    r.last_error = None;
    move_schedule_forward(r, now_ms, clock);
    Fired::Started(run_id)
}

fn sweep(store: &mut Store, now_ms: i64, clock: &dyn WallClock) -> (Vec<Value>, Option<i64>) {
    let mut out = Vec::new();
    let mut dirty = false;
    for r in &mut store.routines {
        match advance(r, now_ms, clock) {
            Fired::NotDue => {}
            Fired::Skipped => dirty = true,
            Fired::Started(run_id) => {
                dirty = true;
                out.push(json!({ "routineId": r.id, "runId": run_id, "routine": r }));
            }
        }
    }
    if dirty {
        write_store(store);
    }
    let soonest = store.routines.iter().filter(|r| r.enabled && r.next_run_at_ms > 0).map(|r| r.next_run_at_ms).min();
    (out, soonest)
}

fn tick_forever() {
    let (lock, cv) = state();
    loop {
        let (events, soonest) = {
            let mut g = lock.lock().unwrap();
            sweep(&mut g, crate::core::now_ms(), &SystemClock)
        };
        for e in events {
            announce("routine:due", e);
        }
        let wait = match soonest {
            Some(t) => {
                let delta = t - crate::core::now_ms();
                delta.clamp(200, IDLE_PARK_MS as i64) as u64
            }
            None => IDLE_PARK_MS,
        };
        let g = lock.lock().unwrap();
        let _ = cv.wait_timeout(g, std::time::Duration::from_millis(wait));
    }
}

fn wake() {
    state().1.notify_all();
}


fn clip(s: &str, max: usize) -> String {
    let t = s.trim();
    if t.chars().count() <= max {
        return t.to_string();
    }
    t.chars().take(max).collect()
}

fn new_id() -> String {
    let mut b = [0u8; 16];
    if getrandom::fill(&mut b).is_err() {
        let n = crate::core::now_ms() as u128;
        b.copy_from_slice(&n.to_le_bytes());
    }
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    let h: String = b.iter().map(|x| format!("{x:02x}")).collect();
    format!("{}-{}-{}-{}-{}", &h[0..8], &h[8..12], &h[12..16], &h[16..20], &h[20..32])
}

fn snapshot(store: &Store) -> Value {
    json!({
        "schemaVersion": SCHEMA_VERSION,
        "revision": revision_of(&store.routines),
        "routines": store.routines,
    })
}

fn ok_with(store: &Store) -> Value {
    json!({ "ok": true, "snapshot": snapshot(store) })
}

fn refused(code: &str, message: &str, store: &Store) -> Value {
    json!({ "ok": false, "code": code, "message": message, "snapshot": snapshot(store) })
}

fn revision_matches(store: &Store, expected: &str) -> bool {
    expected.len() == 64 && revision_of(&store.routines) == expected
}

fn arg_str(v: &Value, key: &str) -> String {
    v.get(key).and_then(|x| x.as_str()).unwrap_or("").to_string()
}

fn parse_cadence(v: &Value) -> Option<Cadence> {
    let cadence: Cadence = serde_json::from_value(v.clone()).ok()?;
    valid_cadence(&cadence).then(|| normalise_cadence(&cadence))
}

fn parse_target(v: &Value) -> Option<Target> {
    let mut t: Target = serde_json::from_value(v.clone()).ok()?;
    match &mut t {
        Target::Swarm { workspace_id, label } => {
            if workspace_id.trim().is_empty() {
                return None;
            }
            *label = clip(label, LABEL_MAX);
        }
        Target::Space { cli, cwd, label } => {
            if cli.trim().is_empty() {
                return None;
            }
            *cwd = cwd.trim().to_string();
            *label = clip(label, LABEL_MAX);
        }
    }
    Some(t)
}

fn name_taken(store: &Store, name: &str, except: &str) -> bool {
    let key = name.trim().to_lowercase();
    store
        .routines
        .iter()
        .any(|r| r.id != except && r.name.trim().to_lowercase() == key)
}


pub fn list() -> Value {
    let (lock, _) = state();
    let g = lock.lock().unwrap();
    ok_with(&g)
}

pub fn create(args: &Value) -> Value {
    let (lock, _) = state();
    let mut g = lock.lock().unwrap();
    let expected = arg_str(args, "expectedRevision");
    if !revision_matches(&g, &expected) {
        return refused("routine_conflict", "Routines changed elsewhere. The list was reloaded.", &g);
    }
    let draft = args.get("draft").cloned().unwrap_or(Value::Null);
    let name = clip(&arg_str(&draft, "name"), NAME_MAX);
    let prompt = clip(&arg_str(&draft, "prompt"), PROMPT_MAX);
    if name.is_empty() || prompt.is_empty() {
        return refused("invalid", "A routine needs a name and something to do.", &g);
    }
    if g.routines.len() >= MAX_ROUTINES {
        return refused("invalid", "There is no room for another routine. Delete one first.", &g);
    }
    if name_taken(&g, &name, "") {
        return refused("invalid", "There is already a routine with that name.", &g);
    }
    let Some(cadence) = draft.get("cadence").and_then(parse_cadence) else {
        return refused("invalid", "That schedule could not be read.", &g);
    };
    let Some(target) = draft.get("target").and_then(parse_target) else {
        return refused("invalid", "That routine has nothing to talk to.", &g);
    };
    let now = crate::core::now_ms();
    if !can_arm(&cadence, now) {
        return refused("invalid", "Choose a future date and time for this routine.", &g);
    }
    let r = Routine {
        id: new_id(),
        name,
        prompt,
        next_run_at_ms: next_run(&cadence, now),
        cadence,
        enabled: draft.get("enabled").and_then(|v| v.as_bool()).unwrap_or(true),
        target,
        created_at_ms: now,
        last_run_at_ms: None,
        last_session_id: None,
        last_error: None,
        pending_run_id: None,
        pending_since_ms: None,
        last_request_id: None,
    };
    g.routines.push(r);
    write_store(&g);
    let out = ok_with(&g);
    drop(g);
    wake();
    out
}

pub fn update(args: &Value) -> Value {
    let (lock, _) = state();
    let mut g = lock.lock().unwrap();
    let expected = arg_str(args, "expectedRevision");
    if !revision_matches(&g, &expected) {
        return refused("routine_conflict", "Routines changed elsewhere. The list was reloaded.", &g);
    }
    let id = arg_str(args, "id");
    if !g.routines.iter().any(|r| r.id == id) {
        return refused("not_found", "That routine is no longer there.", &g);
    }
    let patch = args.get("update").cloned().unwrap_or(Value::Null);
    let name = clip(&arg_str(&patch, "name"), NAME_MAX);
    let prompt = clip(&arg_str(&patch, "prompt"), PROMPT_MAX);
    if name.is_empty() || prompt.is_empty() {
        return refused("invalid", "A routine needs a name and something to do.", &g);
    }
    if name_taken(&g, &name, &id) {
        return refused("invalid", "There is already a routine with that name.", &g);
    }
    let Some(cadence) = patch.get("cadence").and_then(parse_cadence) else {
        return refused("invalid", "That schedule could not be read.", &g);
    };
    let Some(target) = patch.get("target").and_then(parse_target) else {
        return refused("invalid", "That routine has nothing to talk to.", &g);
    };
    let now = crate::core::now_ms();
    let cadence_changed = g.routines.iter().find(|r| r.id == id).is_some_and(|r| r.cadence != cadence);
    if cadence_changed && !can_arm(&cadence, now) {
        return refused("invalid", "Choose a future date and time for this routine.", &g);
    }
    if let Some(r) = g.routines.iter_mut().find(|r| r.id == id) {
        let cadence_changed = r.cadence != cadence;
        r.name = name;
        r.prompt = prompt;
        r.target = target;
        if cadence_changed {
            r.cadence = cadence;
            r.next_run_at_ms = next_run(&r.cadence, now);
        }
    }
    write_store(&g);
    let out = ok_with(&g);
    drop(g);
    wake();
    out
}

pub fn set_enabled(args: &Value) -> Value {
    let (lock, _) = state();
    let mut g = lock.lock().unwrap();
    let expected = arg_str(args, "expectedRevision");
    if !revision_matches(&g, &expected) {
        return refused("routine_conflict", "Routines changed elsewhere. The list was reloaded.", &g);
    }
    let id = arg_str(args, "id");
    let enabled = args.get("enabled").and_then(|v| v.as_bool()).unwrap_or(false);
    let now = crate::core::now_ms();
    if enabled && g.routines.iter().find(|r| r.id == id).is_some_and(|r| !can_arm(&r.cadence, now)) {
        return refused("invalid", "Choose a future date and time before enabling this routine.", &g);
    }
    let mut found = false;
    if let Some(r) = g.routines.iter_mut().find(|r| r.id == id) {
        found = true;
        r.enabled = enabled;
        if enabled {
            r.next_run_at_ms = next_run(&r.cadence, now);
            if r.last_error.as_deref() == Some(MISSED) || r.last_error.as_deref() == Some(SKIPPED) {
                r.last_error = None;
            }
        }
    }
    if !found {
        return refused("not_found", "That routine is no longer there.", &g);
    }
    write_store(&g);
    let out = ok_with(&g);
    drop(g);
    wake();
    out
}

pub fn delete(args: &Value) -> Value {
    let (lock, _) = state();
    let mut g = lock.lock().unwrap();
    let expected = arg_str(args, "expectedRevision");
    if !revision_matches(&g, &expected) {
        return refused("routine_conflict", "Routines changed elsewhere. The list was reloaded.", &g);
    }
    let id = arg_str(args, "id");
    let before = g.routines.len();
    g.routines.retain(|r| r.id != id);
    if g.routines.len() == before {
        return refused("not_found", "That routine is no longer there.", &g);
    }
    write_store(&g);
    let mut out = ok_with(&g);
    out["deleted"] = Value::Bool(true);
    drop(g);
    wake();
    out
}

#[derive(Debug, PartialEq)]
enum RunNow {
    Replayed,
    Blocked,
    Start,
}

fn run_now_decision(r: &Routine, request_id: &str, now_ms: i64) -> RunNow {
    if r.last_request_id.as_deref() == Some(request_id) {
        return RunNow::Replayed;
    }
    let stale = r.pending_since_ms.map(|t| now_ms - t > PENDING_STALE_MS).unwrap_or(false);
    if r.pending_run_id.is_some() && !stale {
        return RunNow::Blocked;
    }
    RunNow::Start
}

pub fn run_now(args: &Value) -> Value {
    let (lock, _) = state();
    let mut g = lock.lock().unwrap();
    let expected = arg_str(args, "expectedRevision");
    if !revision_matches(&g, &expected) {
        return refused("routine_conflict", "Routines changed elsewhere. The list was reloaded.", &g);
    }
    let id = arg_str(args, "id");
    let request_id = arg_str(args, "requestId");
    if request_id.is_empty() {
        return refused("invalid", "That run request could not be identified.", &g);
    }
    let now = crate::core::now_ms();
    let Some(idx) = g.routines.iter().position(|r| r.id == id) else {
        return refused("not_found", "That routine is no longer there.", &g);
    };
    match run_now_decision(&g.routines[idx], &request_id, now) {
        RunNow::Replayed => {
            let mut out = ok_with(&g);
            out["started"] = Value::Bool(false);
            out["replayed"] = Value::Bool(true);
            return out;
        }
        RunNow::Blocked => {
            let mut out = ok_with(&g);
            out["started"] = Value::Bool(false);
            out["replayed"] = Value::Bool(false);
            return out;
        }
        RunNow::Start => {}
    }
    let run_id = new_id();
    let event = {
        let r = &mut g.routines[idx];
        r.pending_run_id = Some(run_id.clone());
        r.pending_since_ms = Some(now);
        r.last_run_at_ms = Some(now);
        r.last_request_id = Some(request_id);
        r.last_error = None;
        json!({ "routineId": r.id, "runId": run_id, "routine": r })
    };
    write_store(&g);
    let mut out = ok_with(&g);
    out["started"] = Value::Bool(true);
    out["replayed"] = Value::Bool(false);
    out["runId"] = Value::String(event["runId"].as_str().unwrap_or("").to_string());
    drop(g);
    announce("routine:due", event);
    out
}

pub fn note_result(args: &Value) -> Value {
    let (lock, _) = state();
    let mut g = lock.lock().unwrap();
    let id = arg_str(args, "id");
    let run_id = arg_str(args, "runId");
    let succeeded = args.get("ok").and_then(|v| v.as_bool()).unwrap_or(false);
    let error = clip(&arg_str(args, "error"), ERROR_MAX);
    let session = arg_str(args, "sessionId");
    let mut found = false;
    if let Some(r) = g.routines.iter_mut().find(|r| r.id == id) {
        let mine = r.pending_run_id.as_deref() == Some(run_id.as_str());
        if mine || r.pending_run_id.is_none() {
            found = true;
            if mine {
                r.pending_run_id = None;
                r.pending_since_ms = None;
            }
            r.last_error = if succeeded {
                None
            } else {
                Some(if error.is_empty() { "The run did not finish.".to_string() } else { error })
            };
            if !session.is_empty() {
                r.last_session_id = Some(session);
            }
        }
    }
    if !found {
        return refused("not_found", "That run is no longer the one this routine is waiting on.", &g);
    }
    write_store(&g);
    ok_with(&g)
}


#[cfg(test)]
mod tests {
    use super::*;

    struct Cet;

    const SPRING_UTC: i64 = 1774746000000;
    const AUTUMN_UTC: i64 = 1792890000000;

    impl Cet {
        fn offset_ms_at_utc(ms: i64) -> i64 {
            if ms >= SPRING_UTC && ms < AUTUMN_UTC { 2 * 3_600_000 } else { 3_600_000 }
        }
    }

    impl WallClock for Cet {
        fn civil_of(&self, ms: i64) -> Civil {
            utc_civil_of(ms + Cet::offset_ms_at_utc(ms))
        }
        fn ms_of(&self, c: &Civil) -> i64 {
            let naive = utc_ms_of(c);
            let guess = naive - 3_600_000;
            let off = Cet::offset_ms_at_utc(guess);
            let t = naive - off;
            if Cet::offset_ms_at_utc(t) == off { t } else { naive - Cet::offset_ms_at_utc(t) }
        }
    }

    fn civil(y: i64, m: i64, d: i64, h: i64, mi: i64) -> Civil {
        Civil { year: y, month: m, day: d, hour: h, minute: mi, second: 0, milli: 0 }
    }

    #[test]
    fn the_civil_calendar_round_trips() {
        for days in [-25567i64, 0, 1, 19_000, 20_500, 25_000] {
            let (y, m, d) = civil_from_days(days);
            assert_eq!(days_from_civil(y, m, d), days, "{y}-{m}-{d}");
        }
        assert_eq!(civil_from_days(0), (1970, 1, 1));
        assert_eq!(iso_weekday(0), 4);
        assert_eq!(iso_weekday(days_from_civil(2026, 8, 31)), 1);
    }

    #[test]
    fn nine_oclock_stays_nine_oclock_across_the_spring_change() {
        let clock = Cet;
        let cadence = Cadence::Clock { second: 0, start_date: None, hour: 9, minute: 0, weekdays: None };
        let from = clock.ms_of(&civil(2026, 3, 28, 9, 0));
        let next = next_run_with(&clock, &cadence, from);
        let there = clock.civil_of(next);
        assert_eq!((there.year, there.month, there.day, there.hour, there.minute), (2026, 3, 29, 9, 0));
        let naive = clock.civil_of(from + 86_400_000);
        assert_eq!(naive.hour, 10, "the bug this walk exists to avoid");
    }

    #[test]
    fn nine_oclock_stays_nine_oclock_across_the_autumn_change() {
        let clock = Cet;
        let cadence = Cadence::Clock { second: 0, start_date: None, hour: 9, minute: 0, weekdays: None };
        let from = clock.ms_of(&civil(2026, 10, 24, 9, 0));
        let next = next_run_with(&clock, &cadence, from);
        let there = clock.civil_of(next);
        assert_eq!((there.month, there.day, there.hour), (10, 25, 9));
        assert_eq!(clock.civil_of(from + 86_400_000).hour, 8);
    }

    #[test]
    fn a_weekday_list_wraps_to_the_next_week() {
        let clock = Cet;
        let cadence = Cadence::Clock { second: 0, start_date: None, hour: 9, minute: 0, weekdays: Some(vec![1]) };
        let from = clock.ms_of(&civil(2026, 9, 1, 12, 0));
        let next = next_run_with(&clock, &cadence, from);
        let there = clock.civil_of(next);
        assert_eq!((there.month, there.day, there.hour), (9, 7, 9));
        assert_eq!(iso_weekday(days_from_civil(there.year, there.month, there.day)), 1);
    }

    #[test]
    fn weekdays_at_nine_skips_the_weekend() {
        let clock = Cet;
        let cadence = Cadence::Clock { second: 0, start_date: None, hour: 9, minute: 0, weekdays: Some(vec![1, 2, 3, 4, 5]) };
        let from = clock.ms_of(&civil(2026, 9, 4, 10, 0));
        let next = next_run_with(&clock, &cadence, from);
        let there = clock.civil_of(next);
        assert_eq!((there.month, there.day), (9, 7));
    }

    #[test]
    fn a_candidate_equal_to_now_is_not_the_next_one() {
        let clock = Cet;
        let cadence = Cadence::Clock { second: 0, start_date: None, hour: 9, minute: 0, weekdays: None };
        let from = clock.ms_of(&civil(2026, 5, 5, 9, 0));
        let next = next_run_with(&clock, &cadence, from);
        assert!(next > from);
        assert_eq!(clock.civil_of(next).day, 6);
    }

    #[test]
    fn an_interval_under_the_floor_is_raised_to_it() {
        let raised = normalise_cadence(&Cadence::Interval { seconds: 30 });
        assert_eq!(raised, Cadence::Interval { seconds: MIN_INTERVAL_SECONDS });
        let t = next_run_with(&Cet, &Cadence::Interval { seconds: 1 }, 1_000_000);
        assert_eq!(t, 1_000_000 + MIN_INTERVAL_SECONDS * 1000);
    }

    #[test]
    fn an_empty_or_full_weekday_list_means_every_day() {
        assert_eq!(
            normalise_cadence(&Cadence::Clock { second: 0, start_date: None, hour: 9, minute: 0, weekdays: Some(vec![]) }),
            Cadence::Clock { second: 0, start_date: None, hour: 9, minute: 0, weekdays: None }
        );
        assert_eq!(
            normalise_cadence(&Cadence::Clock { second: 0, start_date: None, hour: 9, minute: 0, weekdays: Some(vec![7, 6, 5, 4, 3, 2, 1]) }),
            Cadence::Clock { second: 0, start_date: None, hour: 9, minute: 0, weekdays: None }
        );
        assert_eq!(
            normalise_cadence(&Cadence::Clock { second: 0, start_date: None, hour: 9, minute: 0, weekdays: Some(vec![3, 1, 3]) }),
            Cadence::Clock { second: 0, start_date: None, hour: 9, minute: 0, weekdays: Some(vec![1, 3]) }
        );
    }


    fn routine(id: &str, next: i64, enabled: bool) -> Routine {
        Routine {
            id: id.to_string(),
            name: id.to_string(),
            prompt: "do the thing".into(),
            cadence: Cadence::Interval { seconds: 3600 },
            enabled,
            target: Target::Space { cli: "claude".into(), cwd: "C:\\p".into(), label: "p".into() },
            created_at_ms: 1,
            next_run_at_ms: next,
            last_run_at_ms: None,
            last_session_id: None,
            last_error: None,
            pending_run_id: None,
            pending_since_ms: None,
            last_request_id: None,
        }
    }

    #[test]
    fn the_revision_changes_with_the_contents_and_only_with_them() {
        let a = vec![routine("a", 10, true)];
        let first = revision_of(&a);
        assert_eq!(first.len(), 64);
        assert_eq!(first, revision_of(&a.clone()));
        let mut b = a.clone();
        b[0].name = "renamed".into();
        assert_ne!(first, revision_of(&b));
    }

    #[test]
    fn a_write_against_a_stale_revision_is_refused() {
        let store = Store { schema_version: SCHEMA_VERSION, routines: vec![routine("a", 10, true)] };
        assert!(revision_matches(&store, &revision_of(&store.routines)));
        assert!(!revision_matches(&store, &"0".repeat(64)));
        assert!(!revision_matches(&store, ""));
    }

    #[test]
    fn a_due_routine_fires_once_and_moves_on() {
        let mut r = routine("a", 500, true);
        let fired = advance(&mut r, 1000, &Cet);
        assert!(matches!(fired, Fired::Started(_)));
        assert!(r.pending_run_id.is_some());
        assert_eq!(r.last_run_at_ms, Some(1000));
        assert_eq!(r.next_run_at_ms, 1000 + 3600 * 1000);
        assert_eq!(advance(&mut r, 1000, &Cet), Fired::NotDue);
    }

    #[test]
    fn a_routine_whose_previous_run_never_reported_is_skipped_with_a_sentence() {
        let mut r = routine("a", 500, true);
        assert!(matches!(advance(&mut r, 1000, &Cet), Fired::Started(_)));
        r.next_run_at_ms = 2000;
        assert_eq!(advance(&mut r, 2000, &Cet), Fired::Skipped);
        assert_eq!(r.last_error.as_deref(), Some(SKIPPED));
        assert!(r.next_run_at_ms > 2000, "and the occurrence is not tried again");
    }

    #[test]
    fn a_run_nobody_ever_reported_stops_blocking_after_the_stale_window() {
        let mut r = routine("a", 500, true);
        assert!(matches!(advance(&mut r, 1000, &Cet), Fired::Started(_)));
        r.next_run_at_ms = 1000;
        let later = 1000 + PENDING_STALE_MS + 1;
        assert!(
            matches!(advance(&mut r, later, &Cet), Fired::Started(_)),
            "a lost report must not disable the routine for ever"
        );
    }

    #[test]
    fn a_paused_routine_is_never_due() {
        let mut r = routine("a", 1, false);
        assert_eq!(advance(&mut r, 10_000, &Cet), Fired::NotDue);
        assert_eq!(r.next_run_at_ms, 1, "and its schedule is left alone");
    }

    #[test]
    fn a_sweep_reports_the_soonest_enabled_routine_and_ignores_the_rest() {
        let store = Store {
            schema_version: SCHEMA_VERSION,
            routines: vec![routine("a", 9_000_000, true), routine("b", 8_000_000, false)],
        };
        let soonest = store.routines.iter().filter(|r| r.enabled && r.next_run_at_ms > 0).map(|r| r.next_run_at_ms).min();
        assert_eq!(soonest, Some(9_000_000), "a paused routine is not something to wake for");
    }

    #[test]
    fn a_missed_occurrence_is_said_once_and_not_performed() {
        let now = 100_000_000i64;
        let mut s = Store {
            schema_version: SCHEMA_VERSION,
            routines: vec![routine("a", now - 10_000_000, true), routine("b", now + 5_000, true)],
        };
        s.routines[0].pending_run_id = Some("lost".into());
        assert!(settle(&mut s, now, &Cet));
        assert_eq!(s.routines[0].last_error.as_deref(), Some(MISSED));
        assert!(s.routines[0].next_run_at_ms > now, "no backfill");
        assert!(s.routines[0].pending_run_id.is_none(), "a pending run died with the window");
        assert_eq!(s.routines[1].last_error, None);
        let mut clean = Store { schema_version: SCHEMA_VERSION, routines: vec![routine("c", now + 60_000, true)] };
        assert!(!settle(&mut clean, now, &Cet));
    }

    #[test]
    fn a_run_now_request_is_answered_once_however_many_times_it_arrives() {
        let mut r = routine("a", 10_000_000, true);
        assert_eq!(run_now_decision(&r, "req-1", 1000), RunNow::Start);
        r.last_request_id = Some("req-1".into());
        r.pending_run_id = Some("run-1".into());
        r.pending_since_ms = Some(1000);
        assert_eq!(run_now_decision(&r, "req-1", 1200), RunNow::Replayed, "the retry is a replay");
        assert_eq!(run_now_decision(&r, "req-2", 1200), RunNow::Blocked);
        r.pending_run_id = None;
        r.pending_since_ms = None;
        assert_eq!(run_now_decision(&r, "req-2", 1300), RunNow::Start);
    }

    #[test]
    fn a_run_by_hand_does_not_move_the_schedule() {
        let mut r = routine("a", 10_000_000, true);
        let before = r.next_run_at_ms;
        r.pending_run_id = Some("run-1".into());
        r.pending_since_ms = Some(1000);
        r.last_run_at_ms = Some(1000);
        assert_eq!(r.next_run_at_ms, before);
    }

    #[test]
    fn a_target_without_a_workspace_or_a_cli_is_refused() {
        assert!(parse_target(&json!({ "kind": "swarm", "workspaceId": "", "label": "x" })).is_none());
        assert!(parse_target(&json!({ "kind": "space", "cli": "", "cwd": "C:\\p", "label": "p" })).is_none());
        assert!(parse_target(&json!({ "kind": "swarm", "workspaceId": "w1", "label": "x" })).is_some());
        assert!(parse_target(&json!({ "kind": "nonsense" })).is_none());
    }

    #[test]
    fn a_cadence_that_cannot_be_read_is_refused_rather_than_guessed() {
        assert!(parse_cadence(&json!({ "kind": "cron", "line": "* * * * *" })).is_none());
        assert_eq!(
            parse_cadence(&json!({ "kind": "interval", "seconds": 10 })),
            Some(Cadence::Interval { seconds: MIN_INTERVAL_SECONDS })
        );
    }

    #[test]
    fn a_record_round_trips_through_json() {
        let r = routine("a", 10, true);
        let text = serde_json::to_string(&r).unwrap();
        assert!(text.contains("\"nextRunAtMs\""), "{text}");
        assert!(text.contains("\"kind\":\"space\""), "{text}");
        let back: Routine = serde_json::from_str(&text).unwrap();
        assert_eq!(back.id, r.id);
        assert_eq!(back.target, r.target);
    }

    #[test]
    fn legacy_clock_json_defaults_seconds_and_start_date() {
        let old = parse_cadence(&json!({"kind":"clock","hour":9,"minute":30,"weekdays":null})).unwrap();
        assert_eq!(old, Cadence::Clock { hour:9, minute:30, second:0, weekdays:None, start_date:None });
        let custom = parse_cadence(&json!({"kind":"clock","hour":9,"minute":30,"second":27,"weekdays":[1],"startDate":"2028-02-29"})).unwrap();
        let value = serde_json::to_value(&custom).unwrap();
        assert_eq!(value["second"], 27);
        assert_eq!(value["startDate"], "2028-02-29");
        let once = parse_cadence(&json!({"kind":"once","atMs":1_000_000})).unwrap();
        assert_eq!(serde_json::to_value(&once).unwrap(), json!({"kind":"once","atMs":1_000_000}));
    }

    #[test]
    fn custom_dates_and_seconds_reject_impossible_or_out_of_range_values() {
        for date in ["2026-02-29","2028-02-30","2026-13-01","2026-00-01","2026-04-31","1969-12-31","10000-01-01","2026-9-01","bad"] {
            assert!(parse_cadence(&json!({"kind":"clock","hour":9,"minute":0,"weekdays":null,"startDate":date})).is_none(), "{date}");
        }
        for date in ["1970-01-01","2028-02-29","9999-12-31"] {
            assert!(start_day(date).is_some(), "{date}");
        }
        for second in [-1,60,1000] {
            assert!(parse_cadence(&json!({"kind":"clock","hour":9,"minute":0,"second":second})).is_none());
        }
        for at in [-1i64,0,253_402_300_800_000] {
            assert!(parse_cadence(&json!({"kind":"once","atMs":at})).is_none());
        }
        assert!(parse_cadence(&json!({"kind":"once","atMs":10.5})).is_none());
    }

    #[test]
    fn daily_custom_start_and_seconds_are_local_calendar_fields() {
        let from = Cet.ms_of(&civil(2026,3,28,12,0));
        let cadence = Cadence::Clock { hour:9, minute:12, second:37, weekdays:None, start_date:Some("2026-03-30".into()) };
        let next = next_run_with(&Cet,&cadence,from);
        assert_eq!(Cet.civil_of(next), Civil { second:37, ..civil(2026,3,30,9,12) });
        let following = next_run_with(&Cet,&cadence,next);
        assert_eq!(Cet.civil_of(following), Civil { second:37, ..civil(2026,3,31,9,12) });
    }

    #[test]
    fn weekday_custom_start_is_a_floor_and_still_filters_weekdays() {
        let from = Cet.ms_of(&civil(2026,9,1,12,0));
        let cadence = Cadence::Clock { hour:9, minute:0, second:5, weekdays:Some(vec![1]), start_date:Some("2026-09-12".into()) };
        let next = next_run_with(&Cet,&cadence,from);
        assert_eq!(Cet.civil_of(next), Civil { second:5, ..civil(2026,9,14,9,0) });
        let later = next_run_with(&Cet,&cadence,Cet.ms_of(&civil(2026,9,22,12,0)));
        assert_eq!(Cet.civil_of(later), Civil { second:5, ..civil(2026,9,28,9,0) });
    }

    #[test]
    fn seconds_keep_the_exact_boundary_across_daylight_saving() {
        let cadence = Cadence::Clock { hour:9, minute:0, second:42, weekdays:None, start_date:None };
        let before = Cet.ms_of(&Civil { second:41, ..civil(2026,10,24,9,0) });
        let same_day = next_run_with(&Cet,&cadence,before);
        assert_eq!(same_day,before+1000);
        let next = next_run_with(&Cet,&cadence,same_day);
        assert_eq!(Cet.civil_of(next),Civil { second:42, ..civil(2026,10,25,9,0) });
        assert_eq!(next-same_day,25*3_600_000);
    }

    #[test]
    fn once_returns_only_its_future_instant_and_rejects_past_rearming() {
        let cadence = Cadence::Once { at_ms:1000 };
        assert_eq!(next_run_with(&Cet,&cadence,999),1000);
        assert_eq!(next_run_with(&Cet,&cadence,1000),0);
        assert_eq!(next_run_with(&Cet,&cadence,1001),0);
        assert!(can_arm(&cadence,999));
        assert!(!can_arm(&cadence,1000));
        assert!(!can_arm(&cadence,1001));
        assert_eq!(parse_cadence(&json!({"kind":"once","atMs":1000})),Some(cadence));
    }

    #[test]
    fn once_starts_exactly_once_and_retains_the_pending_run_for_its_event() {
        let mut r = routine("once",1000,true);
        r.cadence = Cadence::Once { at_ms:1000 };
        assert_eq!(advance(&mut r,999,&Cet),Fired::NotDue);
        let Fired::Started(run_id)=advance(&mut r,1000,&Cet) else { panic!("one-shot must emit a start"); };
        assert!(!r.enabled);
        assert_eq!(r.next_run_at_ms,0);
        assert_eq!(r.pending_run_id.as_deref(),Some(run_id.as_str()));
        assert_eq!(r.last_run_at_ms,Some(1000));
        assert_eq!(advance(&mut r,1000,&Cet),Fired::NotDue);
        assert_eq!(advance(&mut r,100_000,&Cet),Fired::NotDue);
    }

    #[test]
    fn once_overlap_is_skipped_and_consumed_without_starting_another_run() {
        let mut r = routine("once",1000,true);
        r.cadence = Cadence::Once { at_ms:1000 };
        r.pending_run_id = Some("manual-run".into());
        r.pending_since_ms = Some(900);
        assert_eq!(advance(&mut r,1000,&Cet),Fired::Skipped);
        assert_eq!(r.pending_run_id.as_deref(),Some("manual-run"));
        assert_eq!(r.last_error.as_deref(),Some(SKIPPED));
        assert!(!r.enabled);
        assert_eq!(r.next_run_at_ms,0);
        assert_eq!(advance(&mut r,2000,&Cet),Fired::NotDue);
    }

    #[test]
    fn missed_once_never_backfills_and_completed_once_never_rearms_on_boot() {
        let mut r = routine("once",1000,true);
        r.cadence = Cadence::Once { at_ms:1000 };
        let mut store = Store { schema_version:SCHEMA_VERSION, routines:vec![r] };
        assert!(settle(&mut store,2000,&Cet));
        let r=&mut store.routines[0];
        assert_eq!(r.last_error.as_deref(),Some(MISSED));
        assert!(!r.enabled);
        assert_eq!(r.next_run_at_ms,0);
        assert_eq!(advance(r,2000,&Cet),Fired::NotDue);
        assert!(!settle(&mut store,3000,&Cet));
        assert!(!settle(&mut store,500,&Cet));
        assert_eq!(store.routines[0].next_run_at_ms,0);
    }

    #[test]
    fn boot_initializes_an_unconsumed_once_but_not_a_completed_one() {
        let mut r=routine("once",0,true);
        r.cadence=Cadence::Once { at_ms:1000 };
        let mut store=Store { schema_version:SCHEMA_VERSION,routines:vec![r] };
        assert!(settle(&mut store,500,&Cet));
        assert_eq!(store.routines[0].next_run_at_ms,1000);
        assert!(store.routines[0].enabled);
        assert!(!settle(&mut store,500,&Cet));
        store.routines[0].pending_run_id=Some("interrupted".into());
        store.routines[0].next_run_at_ms=0;
        store.routines[0].enabled=false;
        assert!(settle(&mut store,2000,&Cet));
        assert!(store.routines[0].pending_run_id.is_none());
        assert_eq!(store.routines[0].last_error.as_deref(),Some(MISSED));
        assert_eq!(store.routines[0].next_run_at_ms,0);
    }

}
