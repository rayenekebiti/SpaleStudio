use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};
use tauri::{LogicalPosition, LogicalSize, Manager};

const LABEL_PREFIX: &str = "browser-";

pub const OPEN_PREFIX: &str = "__SPALE_OPEN__";

const OPEN_THROTTLE: Duration = Duration::from_millis(1200);
const OPEN_BURST: usize = 4;
const OPEN_BURST_WINDOW: Duration = Duration::from_secs(5);
static OPEN_TIMES: std::sync::Mutex<Vec<Instant>> = std::sync::Mutex::new(Vec::new());

const SHELL_MARGIN: f64 = 8.0;

pub type Emitter = Arc<dyn Fn(&str, Value) + Send + Sync>;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Bounds {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

struct Live {
    webview: tauri::Webview,
    bounds: Bounds,
    url: String,
    visible: bool,
    hidden_since: Option<Instant>,
    suspended: bool,
    suspend_pending: bool,
    generation: u64,
    last_suspend_attempt: Option<Instant>,
}

struct Slot {
    instance: u64,
    page_revision: u64,
    request: u64,
    live: Option<Live>,
    visible: bool,
    url: String,
    title: String,
    loading: bool,
    last_open: Option<(String, Instant)>,
    driven: u32,
}
#[derive(Default)]
struct State {
    slots: HashMap<String, Slot>,
    active: Option<String>,
}
fn state() -> &'static Mutex<State> {
    static S: OnceLock<Mutex<State>> = OnceLock::new();
    S.get_or_init(|| Mutex::new(State::default()))
}
fn next_generation() -> u64 {
    NEXT_GENERATION.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
}
pub fn workspace_scope(raw: Option<&str>) -> Result<String, String> {
    match raw {
        None => Ok("default".into()),
        Some(scope)
            if scope.starts_with("row:")
                && scope.len() > 4
                && scope.len() <= 256
                && !scope.chars().any(char::is_control) =>
        {
            Ok(scope.into())
        }
        _ => Err("invalid browser workspace".into()),
    }
}
pub fn scope_argument(value: Option<&Value>) -> Result<Option<String>, String> {
    match value {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(scope)) => workspace_scope(Some(scope)).map(Some),
        _ => Err("invalid browser workspace".into()),
    }
}
fn profile_key(scope: &str) -> String {
    use sha2::{Digest, Sha256};
    Sha256::digest(scope.as_bytes())
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}
#[derive(Clone)]
pub struct MountRequest {
    scope: String,
    instance: u64,
    request: u64,
}
impl State {
    fn reserve(&mut self, scope: String) -> MountRequest {
        let request = next_generation();
        for (key, slot) in &mut self.slots {
            slot.visible = *key == scope;
            if let Some(live) = &mut slot.live {
                if live.visible != slot.visible {
                    live.generation = next_generation();
                    live.hidden_since = if slot.visible {
                        None
                    } else {
                        Some(Instant::now())
                    };
                }
                live.visible = slot.visible;
            }
        }
        self.active = Some(scope.clone());
        let slot = self.slots.entry(scope.clone()).or_insert_with(|| Slot {
            instance: next_generation(),
            page_revision: next_generation(),
            request,
            live: None,
            visible: true,
            url: "about:blank".into(),
            title: String::new(),
            loading: false,
            last_open: None,
            driven: 0,
        });
        if slot.live.is_none() {
            slot.instance = next_generation();
        }
        slot.request = request;
        slot.visible = true;
        MountRequest {
            scope,
            instance: slot.instance,
            request,
        }
    }
    fn current(&self, r: &MountRequest) -> bool {
        self.slots
            .get(&r.scope)
            .is_some_and(|s| s.instance == r.instance && s.request == r.request)
    }
    fn owns_instance(&self, scope: &str, instance: u64) -> bool {
        self.slots
            .get(scope)
            .is_some_and(|s| s.instance == instance)
    }
    fn visible(&self, scope: &str, instance: u64) -> bool {
        self.active.as_deref() == Some(scope)
            && self
                .slots
                .get(scope)
                .is_some_and(|s| s.instance == instance && s.visible)
    }
    fn set_visibility(&mut self, scope: &str, visible: bool) -> bool {
        if !self.slots.contains_key(scope) {
            return false;
        }
        if visible {
            self.active = Some(scope.into());
        } else if self.active.as_deref() == Some(scope) {
            self.active = None;
        }
        for (key, slot) in &mut self.slots {
            if key != scope && !visible {
                continue;
            }
            slot.visible = visible && key == scope;
            if let Some(live) = &mut slot.live {
                if live.visible != slot.visible {
                    live.generation = next_generation();
                    live.hidden_since = if slot.visible {
                        None
                    } else {
                        Some(Instant::now())
                    };
                }
                live.visible = slot.visible;
                if slot.visible {
                    live.suspended = false;
                    live.suspend_pending = false;
                }
            }
        }
        true
    }
    fn remove(&mut self, scope: &str) -> Option<Slot> {
        if self.active.as_deref() == Some(scope) {
            self.active = None;
        }
        self.slots.remove(scope)
    }
}
pub fn prepare_mount(scope: Option<&str>) -> Result<MountRequest, String> {
    let scope = workspace_scope(scope)?;
    let (request, hidden) = {
        let mut s = state().lock().unwrap_or_else(|e| e.into_inner());
        let request = s.reserve(scope);
        let hidden = s
            .slots
            .values()
            .filter_map(|slot| {
                slot.live
                    .as_ref()
                    .filter(|l| !l.visible)
                    .map(|l| l.webview.clone())
            })
            .collect::<Vec<_>>();
        (request, hidden)
    };
    for wv in hidden {
        hide_ladder(&wv);
    }
    Ok(request)
}
struct PendingMount(MountRequest);
impl Drop for PendingMount {
    fn drop(&mut self) {
        let mut s = state().lock().unwrap_or_else(|e| e.into_inner());
        if s.current(&self.0)
            && s.slots
                .get(&self.0.scope)
                .is_some_and(|slot| slot.live.is_none())
        {
            s.remove(&self.0.scope);
        }
    }
}
fn instance_current(scope: &str, instance: u64) -> bool {
    state()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .owns_instance(scope, instance)
}
fn emit_state(emit: &Emitter, scope: &str, instance: u64, mut payload: Value) {
    if !live_webview(scope).is_ok_and(|(_, current)| current == instance) {
        return;
    }
    payload["workspaceId"] = json!(scope);
    payload["instanceId"] = json!(instance);
    emit("browser:state", payload);
}

pub fn validate_url(raw: &str) -> Result<String, String> {
    let t = raw.trim();
    if t.is_empty() || t.eq_ignore_ascii_case("about:blank") {
        return Ok("about:blank".to_string());
    }
    let parsed = url::Url::parse(t).map_err(|_| "invalid URL".to_string())?;
    match parsed.scheme() {
        "http" | "https" => {}
        _ => return Err("invalid URL".to_string()),
    }
    if parsed.host_str().map(|h| h.is_empty()).unwrap_or(true) {
        return Err("invalid URL".to_string());
    }
    Ok(parsed.to_string())
}

pub fn parse_bounds(v: &Value) -> Result<Bounds, String> {
    let num = |k: &str| v.get(k).and_then(|n| n.as_f64()).filter(|n| n.is_finite());
    let (Some(x), Some(y), Some(width), Some(height)) =
        (num("x"), num("y"), num("width"), num("height"))
    else {
        return Err("browser bounds must be {x, y, width, height}".to_string());
    };
    if width < 1.0 || height < 1.0 {
        return Err("browser bounds must be at least 1×1".to_string());
    }
    Ok(Bounds {
        x: x.round(),
        y: y.round(),
        width: width.round(),
        height: height.round(),
    })
}

pub fn check_bounds(b: &Bounds, parent_width: f64, fullscreen: bool) -> Result<(), String> {
    if fullscreen {
        return Ok(());
    }
    if b.x < SHELL_MARGIN && b.y < SHELL_MARGIN && b.width > parent_width - 2.0 * SHELL_MARGIN {
        return Err("refusing browser bounds that would cover the app shell".to_string());
    }
    Ok(())
}

pub fn check_open_payload(title: &str, token: &str) -> Result<String, String> {
    use base64::Engine;
    let rest = title
        .strip_prefix(OPEN_PREFIX)
        .ok_or_else(|| "not an open note".to_string())?;
    let raw = base64::engine::general_purpose::STANDARD
        .decode(rest.trim())
        .map_err(|_| "open note is not base64".to_string())?;
    let v: Value = serde_json::from_slice(&raw).map_err(|_| "open note is not JSON".to_string())?;
    let got = v.get("token").and_then(|t| t.as_str()).unwrap_or("");
    if token.is_empty() || got != token {
        return Err("open note is unsigned".to_string());
    }
    let url = v.get("url").and_then(|u| u.as_str()).unwrap_or("");
    let parsed =
        url::Url::parse(url).map_err(|_| "open note carries an invalid URL".to_string())?;
    match parsed.scheme() {
        "http" | "https" => Ok(parsed.to_string()),
        _ => Err("open note carries a non-http URL".to_string()),
    }
}

pub fn throttle_open(last: &mut Option<(String, Instant)>, url: &str, now: Instant) -> bool {
    if let Some((prev, at)) = last {
        if prev == url && now.duration_since(*at) < OPEN_THROTTLE {
            return false;
        }
    }
    {
        let mut times = OPEN_TIMES.lock().unwrap_or_else(|e| e.into_inner());
        if !burst_ok(&mut times, now) {
            return false;
        }
    }
    *last = Some((url.to_string(), now));
    true
}

fn burst_ok(times: &mut Vec<Instant>, now: Instant) -> bool {
    times.retain(|t| now.duration_since(*t) < OPEN_BURST_WINDOW);
    if times.len() >= OPEN_BURST {
        return false;
    }
    times.push(now);
    true
}


fn init_script(token: &str) -> String {
    include_str!(concat!(env!("OUT_DIR"), "/browser_init.js")).replace("%TOKEN%", token)
}

fn token_from_random(fill: impl FnOnce(&mut [u8]) -> Result<(), String>) -> Result<String, String> {
    let mut bytes = [0u8; 16];
    fill(&mut bytes)?;
    Ok(bytes.iter().map(|x| format!("{x:02x}")).collect())
}
fn fresh_token() -> Result<String, String> {
    token_from_random(|bytes| {
        getrandom::fill(bytes).map_err(|_| "secure browser initialization unavailable".into())
    })
}

fn apply_bounds(wv: &tauri::Webview, b: &Bounds) -> Result<(), String> {
    crate::ui_watch::geometry();
    wv.set_position(LogicalPosition::new(b.x, b.y))
        .map_err(|e| e.to_string())?;
    wv.set_size(LogicalSize::new(b.width, b.height))
        .map_err(|e| e.to_string())?;
    Ok(())
}

fn hide_ladder(wv: &tauri::Webview) {
    crate::ui_watch::geometry();
    if wv.hide().is_ok() {
        return;
    }
    if wv
        .set_position(LogicalPosition::new(-32000.0, -32000.0))
        .is_ok()
    {
        return;
    }
    let _ = wv.set_size(LogicalSize::new(1.0, 1.0));
}

fn parent_logical_width(app: &tauri::AppHandle) -> Result<f64, String> {
    let win = app
        .get_window("main")
        .ok_or_else(|| "no main window".to_string())?;
    let scale = win.scale_factor().unwrap_or(1.0);
    let size = win.inner_size().map_err(|e| e.to_string())?;
    Ok(size.to_logical::<f64>(scale).width)
}


pub fn mount(
    app: &tauri::AppHandle,
    emit: Emitter,
    bounds: &Value,
    url: &str,
    fullscreen: bool,
    request: MountRequest,
    resume_existing: bool,
) -> Result<Value, String> {
    let _pending = PendingMount(request.clone());
    let bounds = parse_bounds(bounds)?;
    let url = validate_url(url)?;
    check_bounds(&bounds, parent_logical_width(app)?, fullscreen)?;
    static MOUNT: Mutex<()> = Mutex::new(());
    let _mount = MOUNT.lock().unwrap_or_else(|e| e.into_inner());
    let existing = {
        let mut s = state().lock().unwrap_or_else(|e| e.into_inner());
        if !s.current(&request) {
            return Err("browser mount cancelled".into());
        }
        let slot = s.slots.get_mut(&request.scope).unwrap();
        let target = if resume_existing && slot.live.is_some() {
            slot.url.clone()
        } else {
            url.clone()
        };
        let title = slot.title.clone();
        let loading = slot.loading;
        slot.live.as_mut().map(|live| {
            let changed = live.url != target;
            live.generation = next_generation();
            live.bounds = bounds;
            live.suspended = false;
            live.suspend_pending = false;
            (live.webview.clone(), target, changed, title, loading)
        })
    };
    if let Some((wv, target, changed, title, loading)) = existing {
        apply_bounds(&wv, &bounds)?;
        resume_native(&wv);
        if changed {
            wv.navigate(url::Url::parse(&target).map_err(|e| e.to_string())?)
                .map_err(|e| e.to_string())?;
            remember_url(&request.scope, request.instance, &target, Some(true));
        }
        apply_visibility(&request.scope, request.instance, &wv);
        return Ok(
            json!({"ok":true,"path":"fast","workspaceId":request.scope,"instanceId":request.instance,
            "url":target,"title":title,"isLoading":changed||loading,"navigated":changed}),
        );
    }
    let window = app.get_window("main").ok_or("no main window")?;
    let token = fresh_token()?;
    let profile = crate::core::user_data_path()
        .join("browser-profiles")
        .join(profile_key(&request.scope));
    std::fs::create_dir_all(&profile)
        .map_err(|_| "could not create browser workspace profile".to_string())?;
    let instance = request.instance;
    let nav_emit = emit.clone();
    let nav_scope = request.scope.clone();
    let load_emit = emit.clone();
    let load_scope = request.scope.clone();
    let title_emit = emit.clone();
    let title_scope = request.scope.clone();
    let new_emit = emit.clone();
    let new_scope = request.scope.clone();
    let download_emit = emit.clone();
    let download_scope = request.scope.clone();
    let builder = tauri::webview::WebviewBuilder::new(
        format!("{LABEL_PREFIX}{instance}"),
        tauri::WebviewUrl::External(url::Url::parse("about:blank").unwrap()),
    )
    .data_directory(profile)
    .initialization_script(init_script(&token))
    .disable_drag_drop_handler()
    .zoom_hotkeys_enabled(true)
    .focused(false)
    .on_navigation(move |u| {
        let ok = validate_url(u.as_str()).is_ok() && instance_current(&nav_scope, instance);
        if ok {
            remember_url(&nav_scope, instance, u.as_str(), None);
            emit_state(&nav_emit, &nav_scope, instance, json!({"url":u.as_str()}));
        }
        ok
    })
    .on_page_load(move |_wv, payload| {
        let loading = matches!(payload.event(), tauri::webview::PageLoadEvent::Started);
        remember_url(&load_scope, instance, payload.url().as_str(), Some(loading));
        emit_state(
            &load_emit,
            &load_scope,
            instance,
            json!({"url":payload.url().as_str(),"isLoading":loading}),
        );
    })
    .on_document_title_changed(move |_wv, title| {
        if !instance_current(&title_scope, instance) {
            return;
        }
        if title.starts_with(OPEN_PREFIX) {
            match check_open_payload(&title, &token) {
                Ok(target) => forward_open(&title_emit, &title_scope, instance, &target),
                Err(why) => crate::logline(&format!("[browser] open note refused: {why}")),
            }
            return;
        }
        {
            let mut s = state().lock().unwrap_or_else(|e| e.into_inner());
            if let Some(slot) = s
                .slots
                .get_mut(&title_scope)
                .filter(|s| s.instance == instance)
            {
                if slot.title != title { slot.page_revision=next_generation(); }
                slot.title = title.clone();
            }
        }
        emit_state(&title_emit, &title_scope, instance, json!({"title":title}));
    })
    .on_new_window(move |u, _features| {
        if matches!(u.scheme(), "http" | "https") {
            forward_open(&new_emit, &new_scope, instance, u.as_str());
        }
        tauri::webview::NewWindowResponse::Deny
    })
    .on_download(move |_wv, event| {
        if matches!(event, tauri::webview::DownloadEvent::Requested { .. }) {
            emit_state(
                &download_emit,
                &download_scope,
                instance,
                json!({"error":"Open externally to download"}),
            );
            return false;
        }
        true
    });
    crate::resource::check_browser_spawn()?;
    if !state()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .current(&request)
    {
        return Err("browser mount cancelled".into());
    }
    let wv = window
        .add_child(
            builder,
            LogicalPosition::new(-32000.0, -32000.0),
            LogicalSize::new(1.0, 1.0),
        )
        .map_err(|e| format!("browser webview: {e}"))?;
    hide_ladder(&wv);
    if let Err(error) = install_permission_policy(&wv, request.scope.clone(), instance) {
        let _ = wv.close();
        return Err(error);
    }
    {
        let mut s = state().lock().unwrap_or_else(|e| e.into_inner());
        if !s.current(&request) {
            drop(s);
            let _ = wv.close();
            return Err("browser mount cancelled".into());
        }
        let visible = s.visible(&request.scope, instance);
        let slot = s.slots.get_mut(&request.scope).unwrap();
        slot.page_revision=next_generation();
        slot.url = url.clone();
        slot.loading = true;
        slot.live = Some(Live {
            webview: wv.clone(),
            bounds,
            url: url.clone(),
            visible,
            hidden_since: if visible { None } else { Some(Instant::now()) },
            suspended: false,
            suspend_pending: false,
            generation: next_generation(),
            last_suspend_attempt: None,
        });
    }
    if let Err(error) = wv.navigate(url::Url::parse(&url).map_err(|e| e.to_string())?) {
        let _ = destroy_instance(&request.scope, instance);
        return Err(error.to_string());
    }
    apply_visibility(&request.scope, instance, &wv);
    emit_state(
        &emit,
        &request.scope,
        instance,
        json!({"url":url,"isLoading":true}),
    );
    Ok(
        json!({"ok":true,"path":"cold","workspaceId":request.scope,"instanceId":instance,"url":url,"isLoading":true,"navigated":true}),
    )
}
fn remember_url(scope: &str, instance: u64, url: &str, loading: Option<bool>) {
    {
        let mut s=state().lock().unwrap_or_else(|e|e.into_inner());
        if let Some(slot) = s
            .slots
            .get_mut(scope)
            .filter(|s| s.instance == instance && s.live.is_some())
        {
            slot.page_revision=next_generation();
            slot.url = url.into();
            if let Some(loading) = loading {
                slot.loading = loading;
            }
            if let Some(live) = &mut slot.live {
                live.url = url.into();
            }
        }
    }
}
fn forward_open(emit: &Emitter, scope: &str, instance: u64, url: &str) {
    let allowed = {
        let mut s = state().lock().unwrap_or_else(|e| e.into_inner());
        if !s.visible(scope, instance) {
            return;
        }
        s.slots
            .get_mut(scope)
            .is_some_and(|slot| throttle_open(&mut slot.last_open, url, Instant::now()))
    };
    if allowed {
        emit(
            "browser:openUrl",
            json!({"url":url,"workspaceId":scope,"instanceId":instance}),
        );
    }
}
fn live_webview(scope: &str) -> Result<(tauri::Webview, u64), String> {
    state()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .slots
        .get(scope)
        .and_then(|s| s.live.as_ref().map(|l| (l.webview.clone(), s.instance)))
        .ok_or_else(|| "browser is not mounted for this workspace".into())
}
pub fn bridge_page(scope: &str) -> Result<(tauri::Webview, u64), String> {
    let (webview, instance) = live_webview(scope)?;
    {
        let mut s = state().lock().unwrap_or_else(|e| e.into_inner());
        if let Some(slot) = s.slots.get_mut(scope) {
            slot.driven += 1;
            if let Some(live) = &mut slot.live {
                live.suspended = false;
                live.suspend_pending = false;
            }
        }
    }
    resume_native(&webview);
    Ok((webview, instance))
}
pub fn bridge_release(scope: &str) {
    if let Some(slot) = state().lock().unwrap_or_else(|e| e.into_inner()).slots.get_mut(scope) {
        slot.driven = slot.driven.saturating_sub(1);
    }
}
pub fn bridge_ready(scope: &str) -> bool {
    live_webview(scope).is_ok()
}
pub fn bridge_current(scope: &str, instance: u64) -> bool {
    instance_current(scope, instance)
}
pub fn bridge_page_state(scope: &str) -> (String, String) {
    let s = state().lock().unwrap_or_else(|e| e.into_inner());
    s.slots.get(scope).map(|slot| (slot.url.clone(), slot.title.clone())).unwrap_or_default()
}
fn apply_visibility(scope: &str, instance: u64, wv: &tauri::Webview) {
    let bounds = {
        let s = state().lock().unwrap_or_else(|e| e.into_inner());
        if s.visible(scope, instance) {
            s.slots
                .get(scope)
                .and_then(|s| s.live.as_ref().map(|l| l.bounds))
        } else {
            None
        }
    };
    if let Some(bounds) = bounds {
        resume_native(wv);
        let _ = apply_bounds(wv, &bounds);
        crate::ui_watch::geometry();
        let _ = wv.show();
    } else {
        hide_ladder(wv);
    }
}
pub fn navigate(url: &str, scope: Option<&str>) -> Result<Value, String> {
    let scope = workspace_scope(scope)?;
    let url = validate_url(url)?;
    let (wv, instance) = live_webview(&scope)?;
    wv.navigate(url::Url::parse(&url).map_err(|e| e.to_string())?)
        .map_err(|e| e.to_string())?;
    remember_url(&scope, instance, &url, Some(true));
    Ok(json!({"ok":true,"url":url,"workspaceId":scope,"instanceId":instance}))
}
pub fn set_visible(visible: bool, scope: Option<&str>) -> Result<Value, String> {
    let scope = workspace_scope(scope)?;
    let views = {
        let mut s = state().lock().unwrap_or_else(|e| e.into_inner());
        if !s.set_visibility(&scope, visible) {
            return Ok(json!(false));
        }
        s.slots
            .iter()
            .filter(|(key, _)| visible || **key == scope)
            .filter_map(|(key, slot)| {
                slot.live
                    .as_ref()
                    .map(|live| (key.clone(), slot.instance, live.webview.clone()))
            })
            .collect::<Vec<_>>()
    };
    for (scope, instance, wv) in views {
        apply_visibility(&scope, instance, &wv);
    }
    Ok(json!(true))
}
pub fn reload(scope: Option<&str>) -> Result<Value, String> {
    let scope = workspace_scope(scope)?;
    Ok(json!(
        live_webview(&scope).is_ok_and(|(wv, _)| wv.reload().is_ok())
    ))
}
pub fn stop(scope: Option<&str>) -> Result<Value, String> {
    let scope = workspace_scope(scope)?;
    Ok(json!(
        live_webview(&scope).is_ok_and(|(wv, _)| wv.eval("window.stop()").is_ok())
    ))
}
pub fn go_back(scope: Option<&str>) -> Result<Value, String> {
    let scope = workspace_scope(scope)?;
    Ok(json!(live_webview(&scope).is_ok_and(|(wv, _)| wv
        .eval("window.history.back()")
        .is_ok())))
}
pub fn go_forward(scope: Option<&str>) -> Result<Value, String> {
    let scope = workspace_scope(scope)?;
    Ok(json!(live_webview(&scope).is_ok_and(|(wv, _)| wv
        .eval("window.history.forward()")
        .is_ok())))
}
fn destroy_instance(scope: &str, instance: u64) -> Value {
    let taken = {
        let mut s = state().lock().unwrap_or_else(|e| e.into_inner());
        if !s.owns_instance(scope, instance) {
            return json!(false);
        }
        s.remove(scope)
    };
    if let Some(live) = taken.and_then(|slot| slot.live) {
        hide_ladder(&live.webview);
        let _ = live.webview.close();
    }
    json!(true)
}
pub fn destroy(scope: Option<&str>) -> Result<Value, String> {
    let scope = workspace_scope(scope)?;
    let taken = state()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .remove(&scope);
    let Some(slot) = taken else {
        return Ok(json!(false));
    };
    if let Some(live) = slot.live {
        hide_ladder(&live.webview);
        let _ = live.webview.close();
    }
    Ok(json!(true))
}
#[cfg(windows)]
fn install_permission_policy(
    wv: &tauri::Webview,
    scope: String,
    instance: u64,
) -> Result<(), String> {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2PermissionRequestedEventArgs3, COREWEBVIEW2_PERMISSION_STATE_DEFAULT,
        COREWEBVIEW2_PERMISSION_STATE_DENY,
    };
    use windows061::core::{Interface, BOOL};
    let (tx, rx) = std::sync::mpsc::channel();
    wv.with_webview(move |pw| {
        let result = (|| -> windows061::core::Result<()> {
            unsafe {
                let core = pw.controller().CoreWebView2()?;
                let handler = webview2_com::PermissionRequestedEventHandler::create(Box::new(
                    move |_, args| {
                        if let Some(args) = args {
                            let mut initiated = BOOL::default();
                            let gesture =
                                args.IsUserInitiated(&mut initiated).is_ok() && initiated.as_bool();
                            let visible = state()
                                .lock()
                                .unwrap_or_else(|e| e.into_inner())
                                .visible(&scope, instance);
                            if !gesture || !visible {
                                if let Ok(v3) =
                                    args.cast::<ICoreWebView2PermissionRequestedEventArgs3>()
                                {
                                    let _ = v3.SetSavesInProfile(false);
                                }
                                args.SetState(COREWEBVIEW2_PERMISSION_STATE_DENY)?;
                            } else {
                                args.SetState(COREWEBVIEW2_PERMISSION_STATE_DEFAULT)?;
                            }
                        }
                        Ok(())
                    },
                ));
                core.add_PermissionRequested(&handler, &mut 0i64)?;
                Ok(())
            }
        })();
        let _ = tx.send(result.map_err(|_| "browser permission policy unavailable".to_string()));
    })
    .map_err(|_| "browser permission policy unavailable".to_string())?;
    rx.recv_timeout(Duration::from_secs(8))
        .map_err(|_| "browser permission policy timed out".to_string())?
}
#[cfg(not(windows))]
fn install_permission_policy(_: &tauri::Webview, _: String, _: u64) -> Result<(), String> {
    Ok(())
}

pub fn capture(scope: Option<&str>) -> Result<Vec<u8>, String> {
    let scope = workspace_scope(scope)?;
    let (wv, _) = live_webview(&scope)?;
    capture_png(&wv)
}

fn automation_page_state(s:&State,scope:&str)->Value {
    let Some(slot)=s.slots.get(scope) else{return json!({"scope":scope,"mounted":false,"pageRevision":null});};
    let mut public_url=url::Url::parse(&slot.url).ok();
    if let Some(u)=&mut public_url{let _=u.set_username("");let _=u.set_password(None);u.set_query(None);u.set_fragment(None);}
    let bounds=slot.live.as_ref().map(|l|json!({"width":l.bounds.width,"height":l.bounds.height}));
    let binding=json!({"scope":scope,"instance":slot.instance,"page":slot.page_revision,"url":slot.url,"title":slot.title,"loading":slot.loading,"bounds":bounds});
    use sha2::{Digest,Sha256};let revision:String=Sha256::digest(binding.to_string().as_bytes()).iter().map(|b|format!("{b:02x}")).collect();
    json!({"scope":scope,"mounted":slot.live.is_some(),"pageRevision":revision,"instanceId":slot.instance,"url":public_url.map(|u|u.to_string()),"title":slot.title,"isLoading":slot.loading,"visible":s.visible(scope,slot.instance)&&slot.live.as_ref().is_some_and(|l|l.visible&&!l.suspended),"bounds":bounds})
}
pub fn automation_page_snapshot(scope:&str)->Result<Value,String>{
    let scope=workspace_scope(Some(scope))?;let s=state().lock().unwrap_or_else(|e|e.into_inner());Ok(automation_page_state(&s,&scope))
}
pub fn automation_capture(scope:&str,expected:&str)->Result<Vec<u8>,String>{
    let scope=workspace_scope(Some(scope))?;
    let before=automation_page_snapshot(&scope)?;
    if before["pageRevision"]!=expected||before["visible"]!=true||before["isLoading"]!=false{return Err("The reviewed browser page changed, is loading or is not visible; request browser_page_snapshot again".into());}
    let (wv,instance)=live_webview(&scope)?;
    if before["instanceId"]!=instance{return Err("Browser instance changed before capture".into());}
    let image=capture_png(&wv)?;
    let after=automation_page_snapshot(&scope)?;
    if after["pageRevision"]!=expected||after["visible"]!=true||after["isLoading"]!=false{return Err("Browser changed during capture; no screenshot was saved".into());}
    Ok(image)
}

pub fn capture_to_file(dir: &str, scope: Option<&str>) -> Result<Value, String> {
    let bytes = capture(scope)?;
    let trusted = !dir.trim().is_empty() && crate::core::folder_open_to_run(dir);
    let folder = if trusted {
        std::path::PathBuf::from(dir)
    } else {
        crate::core::user_data_path().join("captures")
    };
    std::fs::create_dir_all(&folder).map_err(|e| format!("create {}: {e}", folder.display()))?;
    let stamp = timestamp();
    let mut path = folder.join(format!("{stamp}.png"));
    let mut n = 1;
    while path.exists() {
        path = folder.join(format!("{stamp}-{n}.png"));
        n += 1;
    }
    std::fs::write(&path, &bytes).map_err(|e| format!("write {}: {e}", path.display()))?;
    let shown = dunce::simplified(&path).to_string_lossy().to_string();
    let mut result=json!({ "ok": true, "path": shown, "bytes": bytes.len(), "inWorkspace": trusted });
    if let Ok(id)=crate::automation_terminal_insert::register_capture(&shown,&bytes,scope.unwrap_or("default")){result["captureId"]=json!(id);}
    Ok(result)
}

pub(crate) fn timestamp() -> String {
    let secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let days = (secs / 86_400) as i64;
    let rem = secs % 86_400;
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = if m <= 2 { y + 1 } else { y };
    format!(
        "{y:04}{m:02}{d:02}-{:02}{:02}{:02}",
        rem / 3600,
        (rem % 3600) / 60,
        rem % 60
    )
}

#[cfg(windows)]
fn capture_png(webview: &tauri::Webview) -> Result<Vec<u8>, String> {
    use std::sync::mpsc;
    use webview2_com::Microsoft::Web::WebView2::Win32::COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_PNG;
    use windows061::Win32::Foundation::HGLOBAL;
    use windows061::Win32::System::Com::StructuredStorage::CreateStreamOnHGlobal;
    use windows061::Win32::System::Com::{IStream, STREAM_SEEK_SET};

    fn read_all(s: &IStream) -> Result<Vec<u8>, String> {
        unsafe { s.Seek(0, STREAM_SEEK_SET, None) }.map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        let mut buf = [0u8; 64 * 1024];
        loop {
            let mut got = 0u32;
            let hr =
                unsafe { s.Read(buf.as_mut_ptr() as *mut _, buf.len() as u32, Some(&mut got)) };
            if hr.is_err() {return Err("Could not finish reading the browser capture stream".into());}
            if got == 0 {
                break;
            }
            if out.len().saturating_add(got as usize)>32*1024*1024{return Err("Browser capture exceeds the 32 MiB limit".into());}
            out.extend_from_slice(&buf[..got as usize]);
        }
        Ok(out)
    }

    let (tx, rx) = mpsc::channel::<Result<Vec<u8>, String>>();
    webview
        .with_webview(move |pw| {
            let started = (|| -> Result<(), String> {
                let controller = pw.controller();
                let core = unsafe { controller.CoreWebView2() }.map_err(|e| e.to_string())?;
                let stream: IStream = unsafe { CreateStreamOnHGlobal(HGLOBAL::default(), true) }
                    .map_err(|e| e.to_string())?;
                let for_read = stream.clone();
                let done = tx.clone();
                let handler = webview2_com::CapturePreviewCompletedHandler::create(Box::new(
                    move |res: windows061::core::Result<()>| {
                        let bytes = res
                            .map_err(|e| e.to_string())
                            .and_then(|_| read_all(&for_read));
                        let _ = done.send(bytes);
                        Ok(())
                    },
                ));
                unsafe {
                    core.CapturePreview(
                        COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_PNG,
                        &stream,
                        &handler,
                    )
                }
                .map_err(|e| e.to_string())
            })();
            if let Err(e) = started {
                let _ = tx.send(Err(format!("capture unsupported: {e}")));
            }
        })
        .map_err(|e| e.to_string())?;
    match rx.recv_timeout(Duration::from_secs(15)) {
        Ok(r) => r,
        Err(_) => Err("capture timed out".to_string()),
    }
}

#[cfg(not(windows))]
fn capture_png(_webview: &tauri::Webview) -> Result<Vec<u8>, String> {
    Err("capture unsupported".to_string())
}


#[cfg(test)]
mod tests {
    #[test]
    fn automation_browser_page_binding_tracks_same_url_and_redacts_url_secrets(){
        let mut s=super::State::default();let scope="row:automation-fixture";s.reserve(scope.into());
        {let slot=s.slots.get_mut(scope).unwrap();slot.url="https://user:pass@example.invalid/page?token=secret#private".into();slot.title="Fixture".into();}
        let first=super::automation_page_state(&s,scope);let encoded=first.to_string();assert!(!encoded.contains("pass"));assert!(!encoded.contains("token=secret"));assert!(!encoded.contains("private"));assert_eq!(first["url"],"https://example.invalid/page");
        assert_eq!(first["pageRevision"],super::automation_page_state(&s,scope)["pageRevision"]);
        s.slots.get_mut(scope).unwrap().page_revision=super::next_generation();assert_ne!(first["pageRevision"],super::automation_page_state(&s,scope)["pageRevision"]);
        let second=super::automation_page_state(&s,scope);s.slots.get_mut(scope).unwrap().title="Changed".into();assert_ne!(second["pageRevision"],super::automation_page_state(&s,scope)["pageRevision"]);
    }
    use super::*;
    use base64::Engine;

    fn note(url: &str, token: &str) -> String {
        let payload = json!({ "url": url, "token": token }).to_string();
        format!(
            "{OPEN_PREFIX}{}",
            base64::engine::general_purpose::STANDARD.encode(payload)
        )
    }

    #[test]
    fn browser_url_accepts_http_https_and_blank() {
        assert_eq!(
            validate_url("https://example.com").unwrap(),
            "https://example.com/"
        );
        assert_eq!(
            validate_url("http://localhost:3000/x?y=1").unwrap(),
            "http://localhost:3000/x?y=1"
        );
        assert_eq!(validate_url("about:blank").unwrap(), "about:blank");
        assert_eq!(validate_url("  ABOUT:BLANK ").unwrap(), "about:blank");
        assert_eq!(validate_url("").unwrap(), "about:blank");
    }

    #[test]
    fn browser_url_rejects_other_schemes_and_junk() {
        for bad in [
            "file:///C:/Windows/system.ini",
            "javascript:alert(1)",
            "data:text/html,hi",
            "ftp://example.com",
            "tauri://localhost",
            "example.com",
            "https://",
            "not a url",
        ] {
            assert_eq!(validate_url(bad).unwrap_err(), "invalid URL", "{bad}");
        }
    }

    #[test]
    fn browser_bounds_refuse_the_shell() {
        let shell = Bounds {
            x: 0.0,
            y: 0.0,
            width: 1400.0,
            height: 900.0,
        };
        assert_eq!(
            check_bounds(&shell, 1400.0, false).unwrap_err(),
            "refusing browser bounds that would cover the app shell"
        );
        assert!(check_bounds(
            &Bounds {
                x: 8.0,
                y: 0.0,
                width: 1400.0,
                height: 900.0
            },
            1400.0,
            false
        )
        .is_ok());
        assert!(check_bounds(
            &Bounds {
                x: 0.0,
                y: 8.0,
                width: 1400.0,
                height: 900.0
            },
            1400.0,
            false
        )
        .is_ok());
        assert!(check_bounds(
            &Bounds {
                x: 0.0,
                y: 0.0,
                width: 1384.0,
                height: 900.0
            },
            1400.0,
            false
        )
        .is_ok());
        assert!(check_bounds(
            &Bounds {
                x: 260.0,
                y: 84.0,
                width: 900.0,
                height: 600.0
            },
            1400.0,
            false
        )
        .is_ok());
        assert!(check_bounds(&shell, 1400.0, true).is_ok());
    }

    #[test]
    fn browser_bounds_parse_and_reject_degenerate() {
        let b = parse_bounds(&json!({ "x": 10.4, "y": 20.6, "width": 300.2, "height": 200.5 }))
            .unwrap();
        assert_eq!(
            b,
            Bounds {
                x: 10.0,
                y: 21.0,
                width: 300.0,
                height: 201.0
            }
        );
        assert!(parse_bounds(&json!({ "x": 0, "y": 0, "width": 0, "height": 10 })).is_err());
        assert!(parse_bounds(&json!({ "x": 0, "y": 0 })).is_err());
        assert!(parse_bounds(&json!("nope")).is_err());
    }

    #[test]
    fn browser_open_note_needs_the_token() {
        assert_eq!(
            check_open_payload(&note("https://a.example/x", "tok"), "tok").unwrap(),
            "https://a.example/x"
        );
        assert!(check_open_payload(&note("https://a.example/x", "other"), "tok").is_err());
        assert!(check_open_payload(&note("https://a.example/x", ""), "tok").is_err());
        assert!(check_open_payload(&note("https://a.example/x", ""), "").is_err());
        assert!(check_open_payload("Ordinary title", "tok").is_err());
        assert!(check_open_payload(&format!("{OPEN_PREFIX}%%%not-base64%%%"), "tok").is_err());
        assert!(check_open_payload(
            &format!(
                "{OPEN_PREFIX}{}",
                base64::engine::general_purpose::STANDARD.encode("[1,2]")
            ),
            "tok"
        )
        .is_err());
    }

    #[test]
    fn browser_open_note_blocks_non_http() {
        for bad in [
            "file:///C:/x",
            "javascript:alert(1)",
            "tauri://localhost",
            "mailto:a@b.c",
            "garbage",
        ] {
            assert!(
                check_open_payload(&note(bad, "tok"), "tok").is_err(),
                "{bad}"
            );
        }
        assert!(check_open_payload(&note("http://plain.example/", "tok"), "tok").is_ok());
    }

    #[test]
    fn browser_open_throttles_repeats() {
        let mut last = None;
        let t0 = Instant::now();
        assert!(throttle_open(&mut last, "https://a.example/", t0));
        assert!(!throttle_open(
            &mut last,
            "https://a.example/",
            t0 + Duration::from_millis(300)
        ));
        assert!(throttle_open(
            &mut last,
            "https://b.example/",
            t0 + Duration::from_millis(300)
        ));
        assert!(throttle_open(
            &mut last,
            "https://a.example/",
            t0 + Duration::from_millis(300) + OPEN_THROTTLE
        ));
    }

    #[test]
    fn browser_init_script_carries_the_token_only_once_per_mount() {
        let a = init_script("abc123");
        assert_eq!(a.matches("abc123").count(), 1);
        assert!(!a.contains("%TOKEN%"));
        assert!(a.contains("requestFullscreen") && a.contains("webkitRequestFullscreen"));
        assert!(a.contains("NotAllowedError"));
        assert_ne!(fresh_token(), fresh_token());
    }

    #[test]
    fn browser_timestamp_is_sortable() {
        let t = timestamp();
        assert_eq!(t.len(), 15, "{t}");
        assert_eq!(&t[8..9], "-");
        assert!(t[..8].chars().all(|c| c.is_ascii_digit()));
    }
}

#[cfg(test)]
mod burst_tests {
    use super::*;

    #[test]
    fn a_burst_of_distinct_urls_is_cut_off() {
        let now = Instant::now();
        let mut times = Vec::new();
        let allowed = (0..8).filter(|_| burst_ok(&mut times, now)).count();
        assert_eq!(allowed, OPEN_BURST, "the flood must stop at the burst size");
        assert!(burst_ok(&mut times, now + OPEN_BURST_WINDOW));
    }

    #[test]
    fn a_non_http_open_note_is_named_for_what_it_is() {
        use base64::Engine;
        let note = base64::engine::general_purpose::STANDARD
            .encode(br#"{"url":"file:///C:/x","token":"t"}"#);
        let err = check_open_payload(&format!("{OPEN_PREFIX}{note}"), "t").unwrap_err();
        assert_eq!(err, "open note carries a non-http URL");
    }
}

pub fn resource_status() -> Value {
    let s = state().lock().unwrap_or_else(|e| e.into_inner());
    let mut active = 0;
    let mut suspended = 0;
    let mut resident = 0;
    let mut pending = 0;
    let scopes=s.slots.iter().map(|(scope,slot)|{
        if let Some(live)=&slot.live{resident+=1;active+=usize::from(live.visible);suspended+=usize::from(live.suspended);pending+=usize::from(live.suspend_pending);}
        json!({"workspaceId":scope,"instanceId":slot.instance,"resident":slot.live.is_some(),"visible":slot.visible,
            "suspended":slot.live.as_ref().is_some_and(|l|l.suspended),"mountPending":slot.live.is_none()})
    }).collect::<Vec<_>>();
    json!({"active":active,"suspended":suspended,"resident":resident,"suspendPending":pending>0,"scopes":scopes})
}
pub fn resource_tick(
    settings: &crate::resource_policy::Settings,
    pressure: crate::resource_policy::Pressure,
) {
    use crate::resource_policy::Pressure;
    if settings.browser_inactive == "active" || !settings.release_inactive {
        return;
    }
    let candidates = {
        let mut s = state().lock().unwrap_or_else(|e| e.into_inner());
        let mut candidates = Vec::new();
        for (scope, slot) in &mut s.slots {
            let Some(l) = &mut slot.live else {
                continue;
            };
            let delay = if pressure >= Pressure::Red {
                0
            } else {
                settings.browser_suspend_after_sec
            };
            if l.visible
                || slot.driven > 0
                || l.suspended
                || l.suspend_pending
                || l.hidden_since
                    .is_none_or(|at| at.elapsed() < Duration::from_secs(delay))
                || l.last_suspend_attempt
                    .is_some_and(|at| at.elapsed() < Duration::from_secs(30))
            {
                continue;
            }
            l.suspend_pending = true;
            l.last_suspend_attempt = Some(Instant::now());
            candidates.push((
                l.webview.clone(),
                scope.clone(),
                slot.instance,
                l.generation,
            ));
        }
        candidates
    };
    for (wv, scope, instance, generation) in candidates {
        suspend_native(wv, scope, instance, generation);
    }
}

#[cfg(windows)]
fn resume_native(webview: &tauri::Webview) {
    use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2_3;
    use windows061::core::Interface;
    let _ = webview.with_webview(|pw| unsafe {
        if let Ok(core) = pw
            .controller()
            .CoreWebView2()
            .and_then(|c| c.cast::<ICoreWebView2_3>())
        {
            let _ = core.Resume();
        }
    });
}
#[cfg(not(windows))]
fn resume_native(_: &tauri::Webview) {}

fn restore_after_suspend(request_generation: u64, current_generation: u64, visible: bool) -> bool {
    request_generation != current_generation && visible
}

#[cfg(windows)]
fn suspend_native(webview: tauri::Webview, scope: String, instance: u64, generation: u64) {
    use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2_3;
    use windows061::core::Interface;
    let completion_webview = webview.clone();
    let completion_scope = scope.clone();
    let callback = move |success: bool| {
        let (restore_visible, recorded) = {
            let mut s = state().lock().unwrap_or_else(|e| e.into_inner());
            if let Some(l) = s
                .slots
                .get_mut(&completion_scope)
                .filter(|s| s.instance == instance)
                .and_then(|s| s.live.as_mut())
            {
                let restore = restore_after_suspend(generation, l.generation, l.visible);
                if l.generation == generation {
                    l.suspend_pending = false;
                    if !l.visible {
                        l.suspended = success;
                    }
                }
                (restore, success && l.generation == generation && !l.visible)
            } else {
                (false, false)
            }
        };
        if restore_visible {
            resume_native(&completion_webview);
            let _ = completion_webview.show();
        }
        if recorded {
            crate::logline("[resources] hidden browser WebView suspended");
        }
    };
    let fail = callback.clone();
    if webview
        .with_webview(move |pw| {
            let request = (|| -> windows061::core::Result<()> {
                {
                    let state = state().lock().unwrap_or_else(|e| e.into_inner());
                    if state
                        .slots
                        .get(&scope)
                        .filter(|s| s.instance == instance)
                        .and_then(|s| s.live.as_ref())
                        .is_none_or(|l| l.generation != generation || l.visible)
                    {
                        return Ok(());
                    }
                }
                let controller = pw.controller();
                let core: ICoreWebView2_3 = unsafe { controller.CoreWebView2()? }.cast()?;
                unsafe {
                    controller.SetIsVisible(false)?;
                }
                let done = callback.clone();
                let handler = webview2_com::TrySuspendCompletedHandler::create(Box::new(
                    move |result, successful| {
                        done(result.is_ok() && successful);
                        Ok(())
                    },
                ));
                unsafe { core.TrySuspend(&handler) }
            })();
            if request.is_err() {
                callback(false);
            }
        })
        .is_err()
    {
        fail(false);
    }
}
#[cfg(not(windows))]
fn suspend_native(_: tauri::Webview, scope: String, instance: u64, _: u64) {
    if let Some(l) = state()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .slots
        .get_mut(&scope)
        .filter(|s| s.instance == instance)
        .and_then(|s| s.live.as_mut())
    {
        l.suspend_pending = false;
    }
}

static NEXT_GENERATION: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);

#[cfg(test)]
mod resource_lifecycle_tests {
    #[test]
    fn stale_suspend_completion_restores_visible_page_without_reloading_it() {
        assert!(super::restore_after_suspend(1, 2, true));
        assert!(!super::restore_after_suspend(1, 2, false));
        assert!(!super::restore_after_suspend(1, 1, false));
        assert!(!super::restore_after_suspend(1, 1, true));
    }
}

#[cfg(test)]
mod workspace_lifecycle_tests {
    use super::*;
    #[test]
    fn explicit_scope_never_falls_back_and_profiles_are_separate() {
        assert_eq!(workspace_scope(None).unwrap(), "default");
        assert_eq!(workspace_scope(Some("row:space-a")).unwrap(), "row:space-a");
        for bad in ["", "default", "row:", "space-a", "row:a\n"] {
            assert!(workspace_scope(Some(bad)).is_err());
        }
        assert!(workspace_scope(Some(&format!("row:{}", "x".repeat(253)))).is_err());
        assert_ne!(profile_key("row:a"), profile_key("row:b"));
        assert_ne!(profile_key("row:a"), profile_key("default"));
        assert!(profile_key("row:../../app")
            .bytes()
            .all(|c| c.is_ascii_hexdigit()));
    }
    #[test]
    fn closing_pending_mount_invalidates_old_result_and_keeps_other_workspace() {
        let mut s = State::default();
        let a = s.reserve("row:a".into());
        let b = s.reserve("row:b".into());
        assert!(s.current(&a));
        assert!(!s.visible("row:a", a.instance));
        assert!(s.visible("row:b", b.instance));
        s.remove("row:a");
        assert!(!s.current(&a));
        assert!(s.current(&b));
        let next = s.reserve("row:a".into());
        assert_ne!(next.instance, a.instance);
        assert!(!s.owns_instance("row:a", a.instance));
        assert!(s.owns_instance("row:a", next.instance));
    }
    #[test]
    fn hidden_pending_page_stays_hidden_and_newer_mount_supersedes_older() {
        let mut s = State::default();
        let a = s.reserve("row:a".into());
        assert!(s.set_visibility("row:a", false));
        assert!(s.current(&a));
        assert!(!s.visible("row:a", a.instance));
        let second = s.reserve("row:a".into());
        assert!(!s.current(&a));
        assert!(s.current(&second));
    }
    #[test]
    fn failed_randomness_never_uses_a_predictable_token() {
        assert!(token_from_random(|_| Err("rng failure".into())).is_err());
        assert_eq!(
            token_from_random(|b| {
                b.fill(42);
                Ok(())
            })
            .unwrap(),
            "2a".repeat(16)
        );
    }
    #[test]
    fn navigation_policy_rejects_privileged_about_and_external_schemes() {
        for bad in [
            "about:config",
            "about:blank?command=1",
            "file:///C:/fixture",
            "spalestudio://invoke",
            "javascript:void(0)",
        ] {
            assert!(validate_url(bad).is_err());
        }
        assert!(validate_url("about:blank").is_ok());
    }
}

pub fn phone_tabs() -> Value {
    let s = state().lock().unwrap_or_else(|e| e.into_inner());
    let tabs: Vec<Value> = s.slots.iter().map(|(scope, slot)| json!({
        "id": scope, "url": slot.url, "title": slot.title, "loading": slot.loading,
        "mounted": slot.live.is_some(), "visible": slot.live.is_some() && s.visible(scope, slot.instance),
    })).collect();
    json!({ "tabs": tabs })
}

const PHONE_READ: &str = "JSON.stringify({title:document.title,url:location.href,text:(document.body?document.body.innerText:'').slice(0,200000)})";

fn phone_find(selector: Option<&str>, text: Option<&str>, then: &str) -> String {
    let selector = serde_json::to_string(&selector).unwrap_or_else(|_| "null".into());
    let text = serde_json::to_string(&text).unwrap_or_else(|_| "null".into());
    format!("(()=>{{const sel={selector},want={text};let el=null;if(sel)el=document.querySelector(sel);else if(want){{const w=want.trim().toLowerCase();const all=[...document.querySelectorAll('a,button,[role=button],[role=link],input,textarea,select,summary,label,[contenteditable=true]')];const said=e=>(e.innerText||e.value||e.placeholder||e.getAttribute('aria-label')||'').trim().toLowerCase();el=all.find(e=>said(e)===w)||all.find(e=>said(e).includes(w));}}if(!el)return JSON.stringify({{ok:false}});el.scrollIntoView({{block:'center'}});{then}}})()")
}

#[cfg(windows)]
fn phone_call(wv: &tauri::Webview, method: &str, params: Value) -> Result<Value, String> {
    use webview2_com::CallDevToolsProtocolMethodCompletedHandler;
    use windows061::core::HSTRING;
    let (tx, rx) = std::sync::mpsc::channel::<Result<String, String>>();
    let method = method.to_string();
    let params = params.to_string();
    let posted = wv.with_webview(move |pw| {
        let answer = tx.clone();
        let started = (|| -> windows061::core::Result<()> {
            let core = unsafe { pw.controller().CoreWebView2() }?;
            let handler = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(move |result: windows061::core::Result<()>, json: String| {
                let _ = answer.send(if result.is_ok() { Ok(json) } else { Err(json) });
                Ok(())
            }));
            unsafe { core.CallDevToolsProtocolMethod(&HSTRING::from(method.as_str()), &HSTRING::from(params.as_str()), &handler) }
        })();
        if let Err(e) = started { let _ = tx.send(Err(e.to_string())); }
    });
    posted.map_err(|e| e.to_string())?;
    let text = rx.recv_timeout(Duration::from_secs(15)).map_err(|_| "The Browser did not answer.".to_string())??;
    serde_json::from_str(&text).map_err(|e| e.to_string())
}

#[cfg(windows)]
fn phone_eval(wv: &tauri::Webview, script: &str) -> Result<Value, String> {
    let answer = phone_call(wv, "Runtime.evaluate", json!({ "expression": script, "returnByValue": true }))?;
    if let Some(error) = answer["exceptionDetails"]["exception"]["description"].as_str() { return Err(error.chars().take(300).collect()); }
    let text = answer["result"]["value"].as_str().ok_or("The page gave no answer.")?;
    serde_json::from_str(text).map_err(|e| e.to_string())
}

#[cfg(windows)]
fn phone_act(wv: &tauri::Webview, action: &str, args: &Value) -> Result<Value, String> {
    let selector = args["selector"].as_str().filter(|s| !s.trim().is_empty());
    let label = args["text"].as_str().filter(|s| !s.trim().is_empty());
    match action {
        "read" => phone_eval(wv, PHONE_READ),
        "click" => {
            if let (Some(x), Some(y)) = (args["x"].as_f64(), args["y"].as_f64()) {
                for kind in ["mousePressed", "mouseReleased"] {
                    phone_call(wv, "Input.dispatchMouseEvent", json!({ "type": kind, "x": x, "y": y, "button": "left", "clickCount": 1 }))?;
                }
                return Ok(json!({ "ok": true }));
            }
            if selector.is_none() && label.is_none() { return Err("Say what to click: selector, text, or x and y.".into()); }
            let found = phone_eval(wv, &phone_find(selector, label, "el.click();return JSON.stringify({ok:true,tag:el.tagName,text:(el.innerText||el.value||'').trim().slice(0,120)});"))?;
            if found["ok"] != true { return Err("Nothing on the page matches that.".into()); }
            Ok(found)
        }
        "type" => {
            let typed = args["value"].as_str().unwrap_or("");
            if selector.is_some() || label.is_some() {
                let found = phone_eval(wv, &phone_find(selector, label, "el.focus();return JSON.stringify({ok:true,tag:el.tagName});"))?;
                if found["ok"] != true { return Err("Nothing on the page matches that.".into()); }
            }
            if !typed.is_empty() { phone_call(wv, "Input.insertText", json!({ "text": typed }))?; }
            if args["submit"] == true {
                for kind in ["keyDown", "keyUp"] {
                    phone_call(wv, "Input.dispatchKeyEvent", json!({ "type": kind, "key": "Enter", "code": "Enter", "windowsVirtualKeyCode": 13, "text": if kind == "keyDown" { "\r" } else { "" } }))?;
                }
            }
            Ok(json!({ "ok": true }))
        }
        _ => Err("action is read, click or type.".into()),
    }
}

#[cfg(windows)]
pub fn phone_page(scope: &str, action: &str, args: &Value) -> Result<Value, String> {
    let scope = workspace_scope(Some(scope))?;
    let (wv, _) = bridge_page(&scope)?;
    let result = phone_act(&wv, action, args);
    bridge_release(&scope);
    result
}

#[cfg(not(windows))]
pub fn phone_page(_: &str, _: &str, _: &Value) -> Result<Value, String> {
    Err("Only on Windows.".into())
}
