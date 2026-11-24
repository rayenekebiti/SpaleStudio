use crate::android;
use serde_json::{json, Value};
use std::io::Read;
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicI64, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};

static GENERATION: AtomicU64 = AtomicU64::new(0);
static TRANSITION: Mutex<()> = Mutex::new(());
fn session_id() -> &'static Mutex<String> {
    static S: OnceLock<Mutex<String>> = OnceLock::new();
    S.get_or_init(|| Mutex::new(String::new()))
}
pub fn is_current(generation: u64) -> bool {
    ACTIVE.load(Ordering::SeqCst) && GENERATION.load(Ordering::SeqCst) == generation
}
type StateCallback = Arc<dyn Fn(&str, &str) + Send + Sync>;
fn state_callback() -> &'static Mutex<Option<(u64, StateCallback)>> {
    static S: OnceLock<Mutex<Option<(u64, StateCallback)>>> = OnceLock::new();
    S.get_or_init(|| Mutex::new(None))
}
pub fn failed(generation: u64, code: &str) {
    let _transition = TRANSITION.lock().unwrap();
    if !is_current(generation) {
        return;
    }
    *state().lock().unwrap() = "error".into();
    crate::android_diagnostics::fault(code);
    let callback = state_callback()
        .lock()
        .unwrap()
        .as_ref()
        .filter(|(g, _)| *g == generation)
        .map(|(_, f)| f.clone());
    if let Some(f) = callback {
        f("error", &provider().lock().unwrap());
    }
}

static ACTIVE: AtomicBool = AtomicBool::new(false);
static FRAME_NUM: AtomicU64 = AtomicU64::new(0);
static STARTED_AT: AtomicI64 = AtomicI64::new(0);
static LAST_FRAME_AT: AtomicI64 = AtomicI64::new(0);

fn provider() -> &'static Mutex<String> {
    static P: OnceLock<Mutex<String>> = OnceLock::new();
    P.get_or_init(|| Mutex::new(String::new()))
}

fn state() -> &'static Mutex<String> {
    static S: OnceLock<Mutex<String>> = OnceLock::new();
    S.get_or_init(|| Mutex::new("idle".into()))
}

fn child() -> &'static Mutex<Option<std::process::Child>> {
    static C: OnceLock<Mutex<Option<std::process::Child>>> = OnceLock::new();
    C.get_or_init(|| Mutex::new(None))
}

fn hidden(mut c: Command) -> Command {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    c.creation_flags(CREATE_NO_WINDOW);
    c
}

struct Config {
    device_id: String,
    max_fps: i64,
    bitrate: i64,
    max_size: i64,
}

fn sanitize(device_id: &str, user: &Value) -> Option<Config> {
    if !android::valid_device_id(device_id) {
        return None;
    }
    let n = |k: &str, default: i64| user.get(k).and_then(|v| v.as_i64()).unwrap_or(default);
    Some(Config {
        device_id: device_id.to_string(),
        max_fps: n("maxFps", 60).clamp(1, 60),
        bitrate: n("bitrate", 8_000_000).clamp(500_000, 20_000_000),
        max_size: n("maxSize", 0).clamp(0, 4096),
    })
}


fn capture_size(device_id: &str, max_size: i64) -> String {
    let size = android::screen_size(device_id);
    let (w, h) = match (
        size.get("width").and_then(|v| v.as_i64()),
        size.get("height").and_then(|v| v.as_i64()),
    ) {
        (Some(w), Some(h)) if w > 0 && h > 0 => (w, h),
        _ => return "720x1280".into(),
    };
    let target = if max_size > 0 { max_size } else { 720 };
    let short = w.min(h) as f64;
    let scale = (target as f64 / short).min(1.0);
    let even = |n: f64| ((n / 2.0).round() as i64) * 2;
    format!("{}x{}", even(w as f64 * scale), even(h as f64 * scale))
}

const NAL_SLICE: u8 = 1;
const NAL_IDR: u8 = 5;
const NAL_SPS: u8 = 7;

fn find_nal_start(buf: &[u8], from: usize) -> Option<(usize, usize)> {
    let mut i = from;
    while i + 3 < buf.len() {
        if buf[i] == 0 && buf[i + 1] == 0 {
            if buf[i + 2] == 1 {
                return Some((i, 3));
            }
            if buf[i + 2] == 0 && buf[i + 3] == 1 {
                return Some((i, 4));
            }
        }
        i += 1;
    }
    None
}

fn codec_from_sps(sps: &[u8]) -> String {
    if sps.len() < 4 {
        return "avc1.42E01E".into();
    }
    format!("avc1.{:02X}{:02X}{:02X}", sps[1], sps[2], sps[3])
}

fn start_screenrecord(
    config: &Config,
    generation: u64,
    send: Arc<dyn Fn(Vec<u8>, Value) + Send + Sync>,
) -> bool {
    if !is_current(generation) {
        return false;
    }
    let Some(adb) = crate::procs::find_adb() else {
        return false;
    };

    let api: i64 = hidden(Command::new(&adb))
        .args([
            "-s",
            &config.device_id,
            "shell",
            "getprop",
            "ro.build.version.sdk",
        ])
        .output()
        .ok()
        .map(|o| {
            String::from_utf8_lossy(&o.stdout)
                .trim()
                .parse()
                .unwrap_or(0)
        })
        .unwrap_or(0);
    if api < 27 {
        return false;
    }

    let size = capture_size(&config.device_id, config.max_size);
    let bitrate = (config.max_fps * 200_000).min(config.bitrate).to_string();
    let spawned = hidden(Command::new(&adb))
        .args([
            "-s",
            &config.device_id,
            "exec-out",
            "screenrecord",
            "--output-format=h264",
            "--bit-rate",
            &bitrate,
            "--size",
            &size,
            "--time-limit",
            "180",
            "-",
        ])
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn();
    let Ok(mut proc) = spawned else { return false };
    let Some(mut out) = proc.stdout.take() else {
        return false;
    };
    {
        let mut current = child().lock().unwrap();
        if !is_current(generation) {
            let _ = proc.kill();
            let _ = proc.wait();
            return false;
        }
        if let Some(mut old) = current.take() {
            let _ = old.kill();
            let _ = old.wait();
        }
        *current = Some(proc);
    }

    let device = config.device_id.clone();
    let fps = config.max_fps;
    let max_size = config.max_size;
    let bitrate_cfg = config.bitrate;

    std::thread::spawn(move || {
        let mut stream: Vec<u8> = Vec::new();
        let mut access_unit: Vec<u8> = Vec::new();
        let mut has_slice = false;
        let mut keyframe = false;
        let mut codec = "avc1.42E01E".to_string();
        let mut buf = vec![0u8; 64 * 1024];

        let flush = |unit: &mut Vec<u8>, has_slice: &mut bool, keyframe: &mut bool, codec: &str| {
            if !*has_slice || unit.is_empty() {
                return;
            }
            let now = crate::core::now_ms();
            let last = LAST_FRAME_AT.swap(now, Ordering::Relaxed);
            let n = FRAME_NUM.fetch_add(1, Ordering::Relaxed) + 1;
            let meta = json!({
                "provider": "screenrecord",
                "pipeline": "h264",
                "codec": codec,
                "keyframe": *keyframe,
                "frameNum": n,
                "timestamp": now - STARTED_AT.load(Ordering::Relaxed),
                "captureLatencyMs": if last == 0 { 0 } else { now - last },
                "byteSize": unit.len(),
            });
            send(std::mem::take(unit), meta);
            *has_slice = false;
            *keyframe = false;
        };

        loop {
            if !is_current(generation) {
                return;
            }
            let read = match out.read(&mut buf) {
                Ok(0) => break,
                Ok(n) => n,
                Err(_) => break,
            };
            stream.extend_from_slice(&buf[..read]);

            loop {
                let Some((first, first_len)) = find_nal_start(&stream, 0) else {
                    break;
                };
                let Some((second, _)) = find_nal_start(&stream, first + first_len) else {
                    break;
                };
                let with_start = stream[first..second].to_vec();
                let body_start = first + first_len;
                let nal_type = if body_start < second {
                    stream[body_start] & 0x1F
                } else {
                    0
                };
                stream.drain(..second);

                match nal_type {
                    NAL_SPS => {
                        codec = codec_from_sps(&with_start[first_len..]);
                        flush(&mut access_unit, &mut has_slice, &mut keyframe, &codec);
                        access_unit.extend_from_slice(&with_start);
                    }
                    NAL_IDR => {
                        if has_slice && with_start.get(first_len + 1).is_some_and(|b| b & 0x80 != 0)
                        {
                            flush(&mut access_unit, &mut has_slice, &mut keyframe, &codec);
                        }
                        keyframe = true;
                        has_slice = true;
                        access_unit.extend_from_slice(&with_start);
                    }
                    NAL_SLICE => {
                        if has_slice && with_start.get(first_len + 1).is_some_and(|b| b & 0x80 != 0)
                        {
                            flush(&mut access_unit, &mut has_slice, &mut keyframe, &codec);
                        }
                        has_slice = true;
                        access_unit.extend_from_slice(&with_start);
                    }
                    _ => access_unit.extend_from_slice(&with_start),
                }
            }

            if stream.len() > 5 * 1024 * 1024 {
                stream.clear();
                access_unit.clear();
                has_slice = false;
            }
        }

        if is_current(generation) {
            std::thread::sleep(std::time::Duration::from_millis(200));
            if is_current(generation) {
                let cfg = Config {
                    device_id: device,
                    max_fps: fps,
                    bitrate: bitrate_cfg,
                    max_size,
                };
                if FRAME_NUM.load(Ordering::Relaxed) == 0 {
                    crate::android_diagnostics::fault("video-unavailable");
                    if start_screenshot(&cfg, generation, send) {
                        *provider().lock().unwrap() = "screenshot".into();
                    } else {
                        failed(generation, "capture-failed");
                    }
                } else {
                    start_screenrecord(&cfg, generation, send);
                }
            }
        }
    });
    true
}


fn png_frame_end(bytes: &[u8]) -> Option<usize> {
    if !bytes.starts_with(&PNG_SIG) {
        return None;
    }
    let mut offset = 8usize;
    while offset.checked_add(12)? <= bytes.len() {
        let len = u32::from_be_bytes(bytes[offset..offset + 4].try_into().ok()?) as usize;
        if len > 20 * 1024 * 1024 {
            return None;
        }
        let end = offset.checked_add(12)?.checked_add(len)?;
        if end > bytes.len() {
            return None;
        }
        if &bytes[offset + 4..offset + 8] == b"IEND" {
            return (len == 0).then_some(end);
        }
        offset = end;
    }
    None
}
const PNG_SIG: [u8; 8] = [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A];

fn start_screenshot(
    config: &Config,
    generation: u64,
    send: Arc<dyn Fn(Vec<u8>, Value) + Send + Sync>,
) -> bool {
    if !is_current(generation) {
        return false;
    }
    let Some(adb) = crate::procs::find_adb() else {
        return false;
    };
    let interval_ms = (1000 / config.max_fps.max(1)).max(16);
    let loop_cmd = format!(
        "while true; do screencap -p; sleep {:.3}; done",
        interval_ms as f64 / 1000.0
    );
    let spawned = hidden(Command::new(&adb))
        .args([
            "-s",
            &config.device_id,
            "exec-out",
            &format!("sh -c '{loop_cmd}'"),
        ])
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn();
    let Ok(mut proc) = spawned else { return false };
    let Some(mut out) = proc.stdout.take() else {
        return false;
    };
    {
        let mut current = child().lock().unwrap();
        if !is_current(generation) {
            let _ = proc.kill();
            let _ = proc.wait();
            return false;
        }
        if let Some(mut old) = current.take() {
            let _ = old.kill();
            let _ = old.wait();
        }
        *current = Some(proc);
    }

    std::thread::spawn(move || {
        let mut stream: Vec<u8> = Vec::new();
        let mut buf = vec![0u8; 64 * 1024];
        loop {
            if !is_current(generation) {
                return;
            }
            let read = match out.read(&mut buf) {
                Ok(0) => {
                    failed(generation, "capture-failed");
                    return;
                }
                Ok(n) => n,
                Err(_) => return,
            };
            stream.extend_from_slice(&buf[..read]);

            while let Some(cut) = png_frame_end(&stream) {
                let frame: Vec<u8> = stream.drain(..cut).collect();
                if frame.len() <= 100 {
                    continue;
                }
                let now = crate::core::now_ms();
                let last = LAST_FRAME_AT.swap(now, Ordering::Relaxed);
                let n = FRAME_NUM.fetch_add(1, Ordering::Relaxed) + 1;
                let meta = json!({
                    "provider": "screenshot",
                    "pipeline": "screencap",
                    "keyframe": true,
                    "frameNum": n,
                    "timestamp": now - STARTED_AT.load(Ordering::Relaxed),
                    "captureLatencyMs": if last == 0 { 0 } else { now - last },
                    "byteSize": frame.len(),
                });
                send(frame, meta);
            }
            if stream.len() > 20 * 1024 * 1024 {
                stream.clear();
            }
        }
    });
    true
}


pub fn start(
    generation: u64,
    device_id: &str,
    user_config: &Value,
    send_frame: impl Fn(Vec<u8>, Value) + Send + Sync + 'static,
    on_state: impl Fn(&str, &str) + Send + Sync + 'static,
) -> Value {
    let Some(config) = sanitize(device_id, user_config) else {
        return json!({ "success": false, "error": "That is not a device." });
    };
    if crate::procs::find_adb().is_none() {
        return json!({ "success": false, "error": "ADB not found" });
    }
    if !is_current(generation) {
        return json!({"success":false,"error":"Preview cancelled"});
    }
    let on_state: StateCallback = Arc::new(on_state);
    let sid = {
        let _transition = TRANSITION.lock().unwrap();
        if !is_current(generation) {
            return json!({"success":false,"error":"Preview cancelled"});
        }
        *state_callback().lock().unwrap() = Some((generation, on_state.clone()));
        on_state("starting", "");
        session_id().lock().unwrap().clone()
    };
    let send_frame = move |frame: Vec<u8>, mut meta: Value| {
        if !is_current(generation) {
            return;
        }
        meta["sessionId"] = json!(sid);
        if meta["provider"] == "emulator" {
            FRAME_NUM.fetch_add(1, Ordering::Relaxed);
        }
        send_frame(frame, meta);
    };
    let send: Arc<dyn Fn(Vec<u8>, Value) + Send + Sync> = Arc::new(send_frame);

    let chosen = if user_config["forceScreenshot"].as_bool() != Some(true)
        && crate::android_emulator::start(
            device_id,
            config.max_size,
            config.max_fps,
            generation,
            send.clone(),
        ) {
        "emulator"
    } else if user_config["forceScreenshot"].as_bool() != Some(true)
        && start_screenrecord(&config, generation, send.clone())
    {
        "screenrecord"
    } else if start_screenshot(&config, generation, send) {
        "screenshot"
    } else {
        let _transition = TRANSITION.lock().unwrap();
        if !is_current(generation) {
            return json!({"success":false,"error":"Preview cancelled"});
        }
        ACTIVE.store(false, Ordering::SeqCst);
        *state().lock().unwrap() = "error".into();
        on_state("error", "");
        return json!({ "success": false, "error": "Nothing on this device could produce a picture." });
    };

    let _transition = TRANSITION.lock().unwrap();
    if !is_current(generation) {
        return json!({"success":false,"error":"Preview cancelled"});
    }
    *provider().lock().unwrap() = chosen.into();
    *state().lock().unwrap() = "streaming".into();
    on_state("streaming", chosen);
    json!({ "success": true, "provider": chosen })
}

pub fn prepare(config: &Value) -> u64 {
    let _transition = TRANSITION.lock().unwrap();
    stop_locked();
    *session_id().lock().unwrap() = config["sessionId"]
        .as_str()
        .unwrap_or("")
        .chars()
        .take(128)
        .collect();
    FRAME_NUM.store(0, Ordering::Relaxed);
    LAST_FRAME_AT.store(0, Ordering::Relaxed);
    STARTED_AT.store(crate::core::now_ms(), Ordering::Relaxed);
    ACTIVE.store(true, Ordering::SeqCst);
    *state().lock().unwrap() = "starting".into();
    GENERATION.load(Ordering::SeqCst)
}
pub fn stop_session(expected: &str) -> Value {
    let _transition = TRANSITION.lock().unwrap();
    if !expected.is_empty() && *session_id().lock().unwrap() != expected {
        return json!({"success":true});
    }
    stop_locked()
}
pub fn stop() -> Value {
    let _transition = TRANSITION.lock().unwrap();
    stop_locked()
}
fn stop_locked() -> Value {
    GENERATION.fetch_add(1, Ordering::SeqCst);
    ACTIVE.store(false, Ordering::SeqCst);
    crate::android_emulator::stop();
    state_callback().lock().unwrap().take();
    if let Some(mut c) = child().lock().unwrap().take() {
        let _ = c.kill();
        let _ = c.wait();
    }
    *provider().lock().unwrap() = String::new();
    *state().lock().unwrap() = "stopped".into();
    json!({ "success": true })
}

pub fn is_mirroring() -> Value {
    json!(ACTIVE.load(Ordering::SeqCst) && *state().lock().unwrap() == "streaming")
}

pub(crate) fn idle_disconnect_guard() -> Result<std::sync::MutexGuard<'static, ()>, String> {
    let guard = TRANSITION.try_lock().map_err(|_| "Android preview transition is active; finish it explicitly before disconnecting")?;
    if ACTIVE.load(Ordering::SeqCst) { return Err("Android preview is active or starting; stop it explicitly before disconnecting".into()); }
    Ok(guard)
}

pub fn stats() -> Value {
    if !ACTIVE.load(Ordering::SeqCst) {
        return Value::Null;
    }
    let frames = FRAME_NUM.load(Ordering::Relaxed);
    let started = STARTED_AT.load(Ordering::Relaxed);
    let elapsed = (crate::core::now_ms() - started).max(1);
    json!({
        "state": state().lock().unwrap().clone(),
        "provider": provider().lock().unwrap().clone(),
        "frames": frames,
        "elapsedMs": elapsed,
        "fps": (frames as f64 * 1000.0 / elapsed as f64 * 10.0).round() / 10.0,
    })
}

pub fn packet(frame: &[u8], meta: &Value) -> Vec<u8> {
    let header = meta.to_string();
    let mut out = Vec::with_capacity(4 + header.len() + frame.len());
    out.extend_from_slice(&(header.len() as u32).to_le_bytes());
    out.extend_from_slice(header.as_bytes());
    out.extend_from_slice(frame);
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn cancelled_sessions_cannot_change_or_stop_the_replacement() {
        let old = prepare(&json!({"sessionId":"old"}));
        let current = prepare(&json!({"sessionId":"new"}));
        failed(old, "capture-failed");
        assert_eq!(*state().lock().unwrap(), "starting");
        stop_session("old");
        assert!(is_current(current));
        assert!(!is_current(old));
        let result = start(old, "emulator-5554", &json!({}), |_, _| {}, |_, _| {});
        assert_eq!(result["success"], json!(false));
        assert!(is_current(current));
        stop_session("new");
        assert!(!is_current(current));
    }

    #[test]
    fn a_start_code_is_found_whichever_length_it_is() {
        let three = [0xAA, 0x00, 0x00, 0x01, 0x65];
        assert_eq!(find_nal_start(&three, 0), Some((1, 3)));
        let four = [0xAA, 0x00, 0x00, 0x00, 0x01, 0x65];
        assert_eq!(find_nal_start(&four, 0), Some((1, 4)));
        assert_eq!(find_nal_start(&[0xAA, 0xBB, 0xCC, 0xDD], 0), None);
    }

    #[test]
    fn the_codec_string_comes_out_of_the_sps() {
        let sps = [0x67, 0x42, 0xE0, 0x1E, 0x00];
        assert_eq!(codec_from_sps(&sps), "avc1.42E01E");
        assert_eq!(codec_from_sps(&[0x67]), "avc1.42E01E");
    }
    #[test]
    fn png_completes_without_waiting_for_next_frame() {
        let mut png = PNG_SIG.to_vec();
        png.extend_from_slice(&[0, 0, 0, 0, b'I', b'E', b'N', b'D', 0, 0, 0, 0]);
        assert_eq!(png_frame_end(&png), Some(20));
        assert_eq!(png_frame_end(&png[..19]), None);
    }

    #[test]
    fn a_configuration_is_bounded_before_it_reaches_a_phone() {
        let wild = json!({ "maxFps": 9000, "bitrate": 999_000_000, "maxSize": 99999 });
        let c = sanitize("emulator-5554", &wild).unwrap();
        assert_eq!(c.max_fps, 60);
        assert_eq!(c.bitrate, 20_000_000);
        assert_eq!(c.max_size, 4096);
        assert!(sanitize("id; calc.exe", &json!({})).is_none());
    }

    #[test]
    fn a_frame_and_its_meta_travel_as_one_message() {
        let meta = json!({ "frameNum": 7, "keyframe": true });
        let frame = vec![1u8, 2, 3, 4];
        let packed = packet(&frame, &meta);
        let len = u32::from_le_bytes(packed[..4].try_into().unwrap()) as usize;
        let header: Value = serde_json::from_slice(&packed[4..4 + len]).unwrap();
        assert_eq!(header["frameNum"], json!(7));
        assert_eq!(&packed[4 + len..], &frame[..]);
    }
}
