use serde_json::{json, Value};
use std::{
    sync::{Arc, Mutex, OnceLock},
    time::Duration,
};
use tonic::{
    client::Grpc,
    codegen::http::uri::PathAndQuery,
    transport::{Channel, Endpoint},
    Request,
};

#[derive(Clone, PartialEq, prost::Message)]
struct ImageFormat {
    #[prost(int32, tag = "1")]
    format: i32,
    #[prost(uint32, tag = "3")]
    width: u32,
    #[prost(uint32, tag = "4")]
    height: u32,
}
#[derive(Clone, PartialEq, prost::Message)]
struct Image {
    #[prost(message, optional, tag = "1")]
    format: Option<ImageFormat>,
    #[prost(bytes = "vec", tag = "4")]
    image: Vec<u8>,
    #[prost(uint32, tag = "5")]
    seq: u32,
    #[prost(uint64, tag = "6")]
    timestamp_us: u64,
}
#[derive(Clone, PartialEq, prost::Message)]
struct Touch {
    #[prost(int32, tag = "1")]
    x: i32,
    #[prost(int32, tag = "2")]
    y: i32,
    #[prost(int32, tag = "3")]
    identifier: i32,
    #[prost(int32, tag = "4")]
    pressure: i32,
}
#[derive(Clone, PartialEq, prost::Message)]
struct TouchEvent {
    #[prost(message, repeated, tag = "1")]
    touches: Vec<Touch>,
}
#[derive(Clone, PartialEq, prost::Message)]
struct Empty {}

#[derive(Clone)]
struct Client {
    channel: Channel,
    token: tonic::metadata::MetadataValue<tonic::metadata::Ascii>,
}
struct Control {
    device: String,
    client: Client,
}
fn control() -> &'static Mutex<Option<Control>> {
    static C: OnceLock<Mutex<Option<Control>>> = OnceLock::new();
    C.get_or_init(|| Mutex::new(None))
}
fn task() -> &'static Mutex<Option<tauri::async_runtime::JoinHandle<()>>> {
    static T: OnceLock<Mutex<Option<tauri::async_runtime::JoinHandle<()>>>> = OnceLock::new();
    T.get_or_init(|| Mutex::new(None))
}
fn discovery(text: &str, serial: u16) -> Option<(u16, String)> {
    let values: std::collections::HashMap<_, _> = text
        .lines()
        .filter_map(|l| l.split_once('='))
        .map(|(k, v)| (k.trim(), v.trim()))
        .collect();
    let port = values
        .get("port.serial")
        .or_else(|| values.get("port.console"))?
        .parse::<u16>()
        .ok()?;
    if port != serial {
        return None;
    }
    let grpc = values
        .get("grpc.port")?
        .parse::<u16>()
        .ok()
        .filter(|p| *p > 0)?;
    let token = values.get("grpc.token")?;
    if token.is_empty() || token.len() > 8192 || !token.is_ascii() {
        return None;
    }
    Some((grpc, token.to_string()))
}
fn find_endpoint(device: &str) -> Option<(u16, String)> {
    let serial = device.strip_prefix("emulator-")?.parse::<u16>().ok()?;
    let dir = std::path::PathBuf::from(std::env::var_os("LOCALAPPDATA")?).join("Temp/avd/running");
    for file in std::fs::read_dir(dir).ok()?.take(64).flatten() {
        let name = file.file_name();
        let name = name.to_string_lossy();
        if !name.starts_with("pid_") || !name.ends_with(".ini") {
            continue;
        }
        if file
            .metadata()
            .ok()
            .is_none_or(|m| !m.is_file() || m.len() > 65536)
        {
            continue;
        }
        if let Ok(text) = std::fs::read_to_string(file.path()) {
            if let Some(endpoint) = discovery(&text, serial) {
                return Some(endpoint);
            }
        }
    }
    None
}
impl Client {
    fn request<T>(&self, message: T) -> Request<T> {
        let mut r = Request::new(message);
        r.metadata_mut().insert("authorization", self.token.clone());
        r
    }
    async fn touch(&self, phase: &str, x: f64, y: f64) -> Result<(), String> {
        if !["start", "move", "end"].contains(&phase)
            || !x.is_finite()
            || !y.is_finite()
            || !(0.0..=16384.0).contains(&x)
            || !(0.0..=16384.0).contains(&y)
        {
            return Err("Invalid touch".into());
        }
        let mut grpc = Grpc::new(self.channel.clone());
        grpc.ready()
            .await
            .map_err(|_| "Emulator control unavailable")?;
        let mut req = self.request(TouchEvent {
            touches: vec![Touch {
                x: x.round() as i32,
                y: y.round() as i32,
                identifier: 0,
                pressure: if phase == "end" { 0 } else { 1024 },
            }],
        });
        req.set_timeout(Duration::from_secs(2));
        let _: tonic::Response<Empty> = grpc
            .unary(
                req,
                PathAndQuery::from_static(
                    "/android.emulation.control.EmulatorController/sendTouch",
                ),
                tonic_prost::ProstCodec::default(),
            )
            .await
            .map_err(|_| "Emulator touch failed")?;
        Ok(())
    }
}
pub async fn touch(device: &str, phase: &str, x: f64, y: f64) -> Option<Result<(), String>> {
    let client = {
        let c = control().lock().unwrap();
        c.as_ref()
            .filter(|c| c.device == device)
            .map(|c| c.client.clone())
    }?;
    Some(client.touch(phase, x, y).await)
}
pub fn stop() {
    if let Some(t) = task().lock().unwrap().take() {
        t.abort();
    }
    control().lock().unwrap().take();
}
pub fn start(
    device: &str,
    max_size: i64,
    max_fps: i64,
    generation: u64,
    send: Arc<dyn Fn(Vec<u8>, Value) + Send + Sync>,
) -> bool {
    let Some((port, token)) = find_endpoint(device) else {
        return false;
    };
    let Ok(token) = format!("Bearer {token}").parse() else {
        return false;
    };
    let started = tauri::async_runtime::block_on(async {
        let channel = Endpoint::from_shared(format!("http://127.0.0.1:{port}"))
            .ok()?
            .connect_timeout(Duration::from_secs(2))
            .connect()
            .await
            .ok()?;
        let client = Client { channel, token };
        let mut grpc =
            Grpc::new(client.channel.clone()).max_decoding_message_size(16 * 1024 * 1024);
        grpc.ready().await.ok()?;
        let edge = if max_size > 0 {
            (max_size * 16 / 9).clamp(480, 1920)
        } else {
            1280
        } as u32;
        let req = client.request(ImageFormat {
            format: 0,
            width: edge,
            height: edge,
        });
        let response: tonic::Response<tonic::Streaming<Image>> = tokio::time::timeout(
            Duration::from_secs(5),
            grpc.server_streaming(
                req,
                PathAndQuery::from_static(
                    "/android.emulation.control.EmulatorController/streamScreenshot",
                ),
                tonic_prost::ProstCodec::default(),
            ),
        )
        .await
        .ok()?
        .ok()?;
        let mut stream = response.into_inner();
        let first = tokio::time::timeout(Duration::from_secs(5), stream.message())
            .await
            .ok()?
            .ok()??;
        Some((client, stream, first))
    });
    let Some((client, mut stream, first)) = started else {
        return false;
    };
    let mut owned = task().lock().unwrap();
    if !crate::stream::is_current(generation) {
        return false;
    }
    *control().lock().unwrap() = Some(Control {
        device: device.into(),
        client,
    });
    let interval = Duration::from_micros(1_000_000 / max_fps.clamp(1, 60) as u64);
    let h = tauri::async_runtime::spawn(async move {
        let mut latest = Some(first);
        let mut last = std::time::Instant::now() - interval;
        loop {
            if !crate::stream::is_current(generation) {
                return;
            }
            if latest.is_some() && last.elapsed() >= interval {
                let frame = latest.take().unwrap();
                if let Some(format) = frame.format {
                    if format.width > 0 && format.height > 0 && !frame.image.is_empty() {
                        last = std::time::Instant::now();
                        let now = crate::core::now_ms();
                        let latency = now
                            .saturating_sub((frame.timestamp_us / 1000) as i64)
                            .clamp(0, 10000);
                        let meta = json!({"provider":"emulator","pipeline":"png","keyframe":true,"width":format.width,"height":format.height,"frameNum":frame.seq,"timestamp":now,"captureLatencyMs":latency,"byteSize":frame.image.len()});
                        send(frame.image, meta);
                    }
                }
            }
            if latest.is_some() {
                match tokio::time::timeout(
                    interval.saturating_sub(last.elapsed()),
                    stream.message(),
                )
                .await
                {
                    Ok(Ok(Some(frame))) => latest = Some(frame),
                    Err(_) => continue,
                    _ => break,
                }
            } else {
                match stream.message().await {
                    Ok(Some(frame)) => latest = Some(frame),
                    _ => break,
                }
            }
        }
        if crate::stream::is_current(generation) {
            crate::stream::failed(generation, "emulator-disconnected");
        }
    });
    *owned = Some(h);
    true
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn discovery_is_serial_scoped_and_requires_authentication() {
        assert!(discovery(
            "port.serial=5554\ngrpc.port=8554\ngrpc.token=test-token",
            5556
        )
        .is_none());
        assert!(discovery("port.serial=5554\ngrpc.port=8554", 5554).is_none());
        assert_eq!(
            discovery(
                "port.serial=5554\ngrpc.port=8554\ngrpc.token=test-token",
                5554
            ),
            Some((8554, "test-token".into()))
        );
    }
    #[test]
    fn touch_wire_matches_android_protocol() {
        use prost::Message;
        let t = TouchEvent {
            touches: vec![Touch {
                x: 10,
                y: 20,
                identifier: 0,
                pressure: 0,
            }],
        };
        assert_eq!(t.encode_to_vec(), vec![10, 4, 8, 10, 16, 20]);
    }
}
