use serde_json::{json, Value};
#[path = "automation_android_restart.rs"]
mod restart;
#[path = "automation_android_wifi.rs"]
pub(crate) mod wifi;
use std::{
    fs::File,
    io::{Read, Write},
    net::{Ipv4Addr, Shutdown, SocketAddr, TcpStream},
    time::{Duration, Instant},
};
const ENDPOINT: SocketAddr = SocketAddr::V4(std::net::SocketAddrV4::new(Ipv4Addr::LOCALHOST, 5037));
const MAX_HOST: usize = 65535;
const MAX_FILE: u64 = 512 * 1024 * 1024;
const IO_ERROR:&str="The existing local ADB server did not finish this one attempt. Device changes may be partial; inspect state before any new action. No daemon was started and no retry was attempted";

#[derive(Clone, Copy)]
pub(crate) struct Target<'a> {
    pub id: &'a str,
    pub server: &'a Value,
}
fn transport_id(id: &str) -> Result<(), String> {
    if id.is_empty()
        || id.len() > 20
        || !id.bytes().all(|b| b.is_ascii_digit())
        || id.parse::<u64>().ok().is_none_or(|v| v == 0)
    {
        Err("Missing exact numeric ADB transport".into())
    } else {
        Ok(())
    }
}
#[derive(Clone, Copy, Debug)]
struct TcpRow {
    state: u32,
    local: u32,
    port: u16,
    remote: u32,
    remote_port: u16,
    pid: u32,
}
fn table_rows(bytes: &[u8]) -> Result<Vec<TcpRow>, String> {
    if bytes.len() < 4 {
        return Err("Local ADB TCP ownership table unavailable".into());
    }
    let count = u32::from_ne_bytes(bytes[..4].try_into().unwrap()) as usize;
    if count > 40000
        || 4usize
            .checked_add(count.checked_mul(24).ok_or("TCP table overflow")?)
            .is_none_or(|n| n > bytes.len())
    {
        return Err("Local ADB TCP ownership table exceeds its bound".into());
    }
    Ok(bytes[4..4 + count * 24]
        .chunks_exact(24)
        .map(|row| {
            let n = |i| u32::from_ne_bytes(row[i..i + 4].try_into().unwrap());
            TcpRow {
                state: n(0),
                local: n(4),
                port: u16::from_be(n(8) as u16),
                remote: n(12),
                remote_port: u16::from_be(n(16) as u16),
                pid: n(20),
            }
        })
        .collect())
}
fn tcp_rows() -> Result<Vec<TcpRow>, String> {
    #[link(name = "iphlpapi")]
    unsafe extern "system" {
        fn GetExtendedTcpTable(
            table: *mut std::ffi::c_void,
            size: *mut u32,
            sort: i32,
            family: u32,
            class: u32,
            reserved: u32,
        ) -> u32;
    }
    let mut size = 0u32;
    unsafe { GetExtendedTcpTable(std::ptr::null_mut(), &mut size, 0, 2, 5, 0) };
    for _ in 0..3 {
        if !(4..=1024 * 1024).contains(&size) {
            return Err("Local ADB TCP ownership table unavailable".into());
        }
        let mut words = vec![0u64; (size as usize + 7) / 8];
        let capacity = words.len() * 8;
        let code = unsafe { GetExtendedTcpTable(words.as_mut_ptr().cast(), &mut size, 0, 2, 5, 0) };
        if code == 122 {
            continue;
        }
        if code != 0 || size as usize > capacity {
            return Err("Cannot identify existing local ADB server".into());
        }
        return table_rows(unsafe {
            std::slice::from_raw_parts(words.as_ptr().cast::<u8>(), size as usize)
        });
    }
    Err("Local ADB ownership changed while inspected".into())
}
fn listener_pid(rows: &[TcpRow]) -> Result<u32, String> {
    let ids = rows
        .iter()
        .filter(|r| r.state == 2 && r.port == 5037 && matches!(r.local, 0 | 0x0100007f))
        .map(|r| r.pid)
        .collect::<Vec<_>>();
    if ids.len() != 1 || ids[0] == 0 {
        return Err("Start or select ADB through the normal Android UI first; automation only uses one existing local server on 127.0.0.1:5037".into());
    }
    Ok(ids[0])
}
fn owns_connection(rows: &[TcpRow], pid: u32, client_port: u16) -> bool {
    rows.iter().any(|r| {
        r.state == 5
            && r.local == 0x0100007f
            && r.port == 5037
            && r.remote == 0x0100007f
            && r.remote_port == client_port
            && r.pid == pid
    })
}
struct Process(windows::Win32::Foundation::HANDLE);
impl Drop for Process {
    fn drop(&mut self) {
        unsafe {
            let _ = windows::Win32::Foundation::CloseHandle(self.0);
        }
    }
}
struct Server {
    process: Process,
    pid: u32,
    review: Value,
    _parents: Vec<File>,
    _image: File,
}
impl Server {
    fn capture() -> Result<Self, String> {
        use std::os::windows::{fs::OpenOptionsExt, io::AsRawHandle};
        use windows::Win32::{
            Foundation::FILETIME,
            System::Threading::{
                GetProcessTimes, OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32,
                PROCESS_QUERY_LIMITED_INFORMATION,
            },
        };
        use windows::Win32::{
            Foundation::HANDLE,
            Storage::FileSystem::{GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION},
        };
        let pid = listener_pid(&tcp_rows()?)?;
        let process = Process(
            unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) }
                .map_err(|_| "Cannot identify existing ADB process")?,
        );
        let (mut created, mut exited, mut kernel, mut user) = (
            FILETIME::default(),
            FILETIME::default(),
            FILETIME::default(),
            FILETIME::default(),
        );
        unsafe { GetProcessTimes(process.0, &mut created, &mut exited, &mut kernel, &mut user) }
            .map_err(|_| "Cannot identify ADB process generation")?;
        if exited.dwHighDateTime != 0 || exited.dwLowDateTime != 0 {
            return Err("Existing ADB server stopped during inspection".into());
        }
        let mut path = vec![0u16; 32768];
        let mut len = path.len() as u32;
        unsafe {
            QueryFullProcessImageNameW(
                process.0,
                PROCESS_NAME_WIN32,
                windows::core::PWSTR(path.as_mut_ptr()),
                &mut len,
            )
        }
        .map_err(|_| "Cannot identify ADB server executable")?;
        let running = String::from_utf16(&path[..len as usize])
            .map_err(|_| "ADB executable path is invalid")?;
        let path = dunce::canonicalize(running).map_err(|_| "ADB executable is unavailable")?;
        let selected = crate::procs::find_adb()
            .and_then(|p| dunce::canonicalize(p).ok())
            .ok_or("Select an installed Android SDK in the normal app first")?;
        if path != selected
            || !path.is_absolute()
            || path.to_string_lossy().starts_with(r"\\")
            || !path
                .file_name()
                .is_some_and(|n| n.to_string_lossy().eq_ignore_ascii_case("adb.exe"))
        {
            return Err("Existing ADB server does not match the app's selected local Platform Tools; resolve it in the Android UI".into());
        }
        let parents = crate::automation_browser::lock_directory(
            path.parent().ok_or("Missing ADB executable parent")?,
        )?;
        let image = std::fs::OpenOptions::new()
            .read(true)
            .share_mode(1)
            .custom_flags(0x00200000)
            .open(&path)
            .map_err(|_| "Existing ADB executable is busy")?;
        let m = image
            .metadata()
            .map_err(|_| "Cannot inspect existing ADB executable")?;
        let mut info = BY_HANDLE_FILE_INFORMATION::default();
        unsafe { GetFileInformationByHandle(HANDLE(image.as_raw_handle()), &mut info) }
            .map_err(|_| "ADB executable identity unavailable")?;
        if !m.is_file() || m.len() > MAX_FILE || info.dwFileAttributes & 0x400 != 0 {
            return Err("Existing ADB executable must be an ordinary bounded file".into());
        }
        let review = json!({"endpoint":"127.0.0.1:5037","pid":pid,"startedAt":(((created.dwHighDateTime as u64)<<32)|created.dwLowDateTime as u64).to_string(),"executable":path,"fileIdentity":[info.dwVolumeSerialNumber,info.nFileIndexHigh,info.nFileIndexLow],"authority":"existing selected local ADB server; no server, key or transport setup"});
        if listener_pid(&tcp_rows()?)? != pid {
            return Err("ADB server changed during inspection".into());
        }
        Ok(Self {
            process,
            pid,
            review,
            _parents: parents,
            _image: image,
        })
    }
    fn alive(&self) -> Result<(), String> {
        use windows::Win32::{Foundation::FILETIME, System::Threading::GetProcessTimes};
        let (mut c, mut e, mut k, mut u) = (
            FILETIME::default(),
            FILETIME::default(),
            FILETIME::default(),
            FILETIME::default(),
        );
        unsafe { GetProcessTimes(self.process.0, &mut c, &mut e, &mut k, &mut u) }
            .map_err(|_| "ADB server process disappeared")?;
        if e.dwHighDateTime != 0 || e.dwLowDateTime != 0 {
            return Err("The reviewed ADB server stopped; inspect a fresh device snapshot".into());
        }
        Ok(())
    }
    fn connect(&self, deadline: Instant) -> Result<BoundStream, String> {
        self.alive()?;
        let left = remaining(deadline).map_err(|_| IO_ERROR)?;
        let stream = TcpStream::connect_timeout(&ENDPOINT, left.min(Duration::from_secs(2)))
            .map_err(|_| "Existing local ADB server is unavailable; no server was started")?;
        let port = stream
            .local_addr()
            .map_err(|_| "ADB connection identity unavailable")?
            .port();
        if !owns_connection(&tcp_rows()?, self.pid, port) {
            return Err("ADB connection owner changed; no service was requested".into());
        }
        self.alive()?;
        Ok(BoundStream { stream, deadline })
    }
}
fn remaining(deadline: Instant) -> std::io::Result<Duration> {
    deadline
        .checked_duration_since(Instant::now())
        .filter(|v| !v.is_zero())
        .ok_or_else(|| std::io::Error::new(std::io::ErrorKind::TimedOut, "ADB deadline"))
}
struct BoundStream {
    stream: TcpStream,
    deadline: Instant,
}
impl Read for BoundStream {
    fn read(&mut self, b: &mut [u8]) -> std::io::Result<usize> {
        self.stream
            .set_read_timeout(Some(remaining(self.deadline)?))?;
        self.stream.read(b)
    }
}
impl Write for BoundStream {
    fn write(&mut self, b: &[u8]) -> std::io::Result<usize> {
        self.stream
            .set_write_timeout(Some(remaining(self.deadline)?))?;
        self.stream.write(b)
    }
    fn flush(&mut self) -> std::io::Result<()> {
        self.stream.flush()
    }
}
fn request<S: Read + Write>(stream: &mut S, service: &str) -> Result<(), String> {
    if service.is_empty() || service.len() > MAX_HOST || service.contains('\0') {
        return Err("ADB service exceeds its finite wire limit".into());
    }
    stream
        .write_all(format!("{:04x}", service.len()).as_bytes())
        .and_then(|_| stream.write_all(service.as_bytes()))
        .map_err(|_| IO_ERROR)?;
    let mut status = [0u8; 4];
    stream.read_exact(&mut status).map_err(|_| IO_ERROR)?;
    match &status {
        b"OKAY" => Ok(()),
        b"FAIL" => {
            let _ = host_body(stream, 4096)?;
            Err("Existing ADB server refused this service; no alternate transport or daemon setup was attempted".into())
        }
        _ => Err("Existing ADB server returned an invalid status".into()),
    }
}
fn host_body(stream: &mut impl Read, limit: usize) -> Result<Vec<u8>, String> {
    let mut header = [0u8; 4];
    stream.read_exact(&mut header).map_err(|_| IO_ERROR)?;
    if !header.iter().all(u8::is_ascii_hexdigit) {
        return Err("ADB returned an invalid frame length".into());
    }
    let size = usize::from_str_radix(std::str::from_utf8(&header).unwrap(), 16)
        .map_err(|_| "ADB frame length invalid")?;
    if size > limit {
        return Err("ADB response exceeded its bound".into());
    }
    let mut data = vec![0; size];
    stream.read_exact(&mut data).map_err(|_| IO_ERROR)?;
    Ok(data)
}
fn host_query(server: &Server, service: &str) -> Result<Vec<u8>, String> {
    let mut stream = server.connect(Instant::now() + Duration::from_secs(5))?;
    request(&mut stream, service)?;
    let bytes = host_body(&mut stream, MAX_HOST)?;
    server.alive()?;
    Ok(bytes)
}
pub(crate) fn rows(bytes: &[u8], server: &Value) -> Result<Value, String> {
    if bytes.len() > MAX_HOST {
        return Err("ADB device list exceeded its wire bound".into());
    }
    let text = std::str::from_utf8(bytes).map_err(|_| "ADB device list is not UTF-8")?;
    let mut rows = Vec::new();
    let mut ids = std::collections::HashSet::new();
    for line in text.lines().filter(|s| !s.trim().is_empty()) {
        let fields = line.split_whitespace().collect::<Vec<_>>();
        if fields.len() < 2
            || fields.len() > 20
            || rows.len() >= 256
            || fields
                .iter()
                .any(|s| s.len() > 1024 || s.chars().any(char::is_control))
        {
            return Err("ADB device list has an unsupported row".into());
        }
        let id = fields[0];
        if !crate::android::valid_device_id(id) || id.starts_with('-') || !ids.insert(id) {
            return Err("ADB device identities are invalid or ambiguous".into());
        }
        let field = |prefix: &str| {
            fields
                .iter()
                .find_map(|v| v.strip_prefix(prefix))
                .map(str::to_owned)
        };
        let model = field("model:");
        let emu = id.starts_with("emulator-");
        let status = match fields[1] {
            "device" => "online",
            "offline" => "offline",
            "unauthorized" => "unauthorized",
            "authorizing" => "authorizing",
            "connecting" => "booting",
            "no" => "no_permissions",
            _ => return Err("ADB returned an unknown device state".into()),
        };
        rows.push(json!({"id":id,"status":status,"name":model.clone().or_else(||field("device:")).map(|s|s.replace('_'," ")).unwrap_or_else(||id.into()),"model":model,"type":if emu{"emulator"}else{"physical"},"connectionType":if emu{"emulator"}else if id.contains(':'){"wifi"}else{"usb"},"transportId":field("transport_id:"),"adbServer":server}));
    }
    Ok(json!(rows))
}
pub(crate) fn devices() -> Result<Value, String> {
    let server = Server::capture()?;
    rows(&host_query(&server, "host:devices-l")?, &server.review)
}
pub(crate) fn disconnect(endpoint: &str, expected: &Value) -> Result<Vec<u8>, String> {
    let a = endpoint
        .parse::<std::net::SocketAddrV4>()
        .map_err(|_| "Invalid exact Wi-Fi endpoint")?;
    if a.port() == 0
        || a.ip().is_unspecified()
        || a.ip().is_multicast()
        || a.ip().is_broadcast()
        || a.to_string() != endpoint
    {
        return Err("Invalid exact Wi-Fi endpoint".into());
    }
    let server = Server::capture()?;
    check_server(expected, &server.review)?;
    host_query(&server, &format!("host:disconnect:{endpoint}"))
}
fn check_server(expected: &Value, current: &Value) -> Result<(), String> {
    if !expected.is_object() || expected != current {
        return Err(
            "The reviewed ADB server generation changed; inspect a fresh device snapshot".into(),
        );
    }
    Ok(())
}
fn open_shell(
    stream: &mut (impl Read + Write),
    id: &str,
    command: &str,
    verify: impl FnOnce() -> Result<(), String>,
) -> Result<(), String> {
    transport_id(id)?;
    request(stream, &format!("host:transport-id:{id}"))?;
    verify()?;
    request(stream, &format!("shell,v2,raw:{command}"))
}
fn frame(stream: &mut impl Write, id: u8, bytes: &[u8]) -> Result<(), String> {
    let size = u32::try_from(bytes.len()).map_err(|_| "ADB input frame too large")?;
    stream
        .write_all(&[id])
        .and_then(|_| stream.write_all(&size.to_le_bytes()))
        .and_then(|_| stream.write_all(bytes))
        .map_err(|_| IO_ERROR.into())
}
fn send_input(stream: &mut impl Write, input: Option<File>) -> Result<(), String> {
    if let Some(mut input) = input {
        let mut buffer = [0u8; 65536];
        let mut total = 0u64;
        loop {
            let n = input
                .read(&mut buffer)
                .map_err(|_| "Held upload input unavailable")?;
            if n == 0 {
                break;
            }
            total += n as u64;
            if total > MAX_FILE {
                return Err("Upload exceeds its finite bound".into());
            }
            frame(stream, 0, &buffer[..n])?;
        }
    }
    frame(stream, 4, &[])
}
fn shell_output(
    stream: &mut impl Read,
    mut sink: Option<File>,
    limit: u64,
) -> Result<crate::android::AutomationOutput, String> {
    let mut stdout = Vec::new();
    let mut stderr = Vec::new();
    let mut total = 0u64;
    let mut buffer = [0u8; 65536];
    for _ in 0..100000 {
        let mut header = [0u8; 5];
        stream.read_exact(&mut header).map_err(|_| IO_ERROR)?;
        let mut size = u32::from_le_bytes(header[1..].try_into().unwrap()) as usize;
        if size > 1024 * 1024 {
            return Err("ADB shell frame exceeds its bound; output may be partial".into());
        }
        if header[0] == 3 {
            if size != 1 {
                return Err("ADB returned an invalid exit frame".into());
            }
            let mut exit = [0];
            stream.read_exact(&mut exit).map_err(|_| IO_ERROR)?;
            if exit[0] != 0 {
                return Err(format!("Device command failed with exit {}; changes may be partial and were not retried",exit[0]));
            }
            if let Some(sink) = sink.as_mut() {
                sink.sync_all()
                    .map_err(|_| "Download staging flush failed")?;
            }
            return Ok(crate::android::AutomationOutput {
                stdout,
                stderr: String::from_utf8_lossy(&stderr).into_owned(),
            });
        }
        if !matches!(header[0], 1 | 2) {
            return Err("ADB returned an unsupported shell frame".into());
        }
        if header[0] == 1 {
            total = total
                .checked_add(size as u64)
                .ok_or("ADB output overflow")?;
            if total > limit {
                return Err(
                    "Device output exceeded its reviewed bound; output may be partial".into(),
                );
            }
        } else if stderr.len() + size > 65536 {
            return Err("Device error output exceeded its bound".into());
        }
        while size > 0 {
            let n = size.min(buffer.len());
            stream.read_exact(&mut buffer[..n]).map_err(|_| IO_ERROR)?;
            if header[0] == 1 {
                if let Some(sink) = sink.as_mut() {
                    sink.write_all(&buffer[..n])
                        .map_err(|_| "Download staging write failed")?;
                } else {
                    stdout.extend_from_slice(&buffer[..n]);
                }
            } else {
                stderr.extend_from_slice(&buffer[..n]);
            }
            size -= n;
        }
    }
    Err("ADB shell exceeded its frame count bound".into())
}
pub(crate) fn shell(
    target: Target<'_>,
    command: &str,
    timeout_ms: u64,
    sink: Option<File>,
    limit: u64,
    input: Option<File>,
) -> Result<crate::android::AutomationOutput, String> {
    transport_id(target.id)?;
    if command.is_empty()
        || command.len() > 60000
        || command.contains('\0')
        || limit > MAX_FILE
        || !(1..=300000).contains(&timeout_ms)
    {
        return Err("Unsupported bounded Android command envelope".into());
    }
    let server = Server::capture()?;
    check_server(target.server, &server.review)?;
    let deadline = Instant::now() + Duration::from_millis(timeout_ms);
    let mut stream = server.connect(deadline)?;
    open_shell(&mut stream, target.id, command, || server.alive())?;
    if input.is_none() {
        frame(&mut stream, 4, &[])?;
        let result = shell_output(&mut stream, sink, limit);
        let _ = stream.stream.shutdown(Shutdown::Both);
        return result.and_then(|out| {
            server.alive()?;
            Ok(out)
        });
    }
    let mut writer = BoundStream {
        stream: stream
            .stream
            .try_clone()
            .map_err(|_| "ADB input stream unavailable")?,
        deadline,
    };
    let (send, receive) = std::sync::mpsc::channel();
    let input_thread = std::thread::spawn(move || {
        let result = send_input(&mut writer, input);
        let _ = send.send(result);
    });
    let result = shell_output(&mut stream, sink, limit);
    if result.is_err() {
        let _ = stream.stream.shutdown(Shutdown::Both);
    }
    let input_result = receive
        .recv_timeout(Duration::from_secs(2))
        .map_err(|_| IO_ERROR);
    if input_result.is_ok() {
        let _ = input_thread.join();
    }
    let _ = stream.stream.shutdown(Shutdown::Both);
    result.and_then(|out| {
        input_result??;
        server.alive()?;
        Ok(out)
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    struct Script {
        read: std::io::Cursor<Vec<u8>>,
        written: Vec<u8>,
        chunk: usize,
        timeout: bool,
    }
    impl Script {
        fn new(bytes: &[u8]) -> Self {
            Self {
                read: std::io::Cursor::new(bytes.to_vec()),
                written: Vec::new(),
                chunk: 3,
                timeout: false,
            }
        }
    }
    impl Read for Script {
        fn read(&mut self, b: &mut [u8]) -> std::io::Result<usize> {
            if self.timeout {
                return Err(std::io::Error::new(std::io::ErrorKind::TimedOut, "fixture"));
            }
            let n = b.len().min(self.chunk);
            self.read.read(&mut b[..n])
        }
    }
    impl Write for Script {
        fn write(&mut self, b: &[u8]) -> std::io::Result<usize> {
            let n = b.len().min(self.chunk);
            self.written.extend_from_slice(&b[..n]);
            Ok(n)
        }
        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }
    fn packet(id: u8, data: &[u8]) -> Vec<u8> {
        let mut out = vec![id];
        out.extend_from_slice(&(data.len() as u32).to_le_bytes());
        out.extend_from_slice(data);
        out
    }
    #[test]
    fn automation_adb_host_queries_use_framed_existing_server_only() {
        let body = b"fixture device model:Fixture transport_id:7\n";
        let mut input = b"OKAY".to_vec();
        input.extend_from_slice(format!("{:04x}", body.len()).as_bytes());
        input.extend_from_slice(body);
        let mut s = Script::new(&input);
        request(&mut s, "host:devices-l").unwrap();
        assert_eq!(host_body(&mut s, 65535).unwrap(), body);
        assert_eq!(s.written, b"000ehost:devices-l");
        assert_eq!(ENDPOINT.to_string(), "127.0.0.1:5037");
        let source = include_str!("automation_adb.rs")
            .split("#[cfg(test)]")
            .next()
            .unwrap();
        for forbidden in [
            "Command::new",
            "TcpListener",
            "ADB_SERVER_SOCKET",
            "ANDROID_ADB_SERVER_PORT",
            "ADB_VENDOR_KEYS",
            "env::var",
        ] {
            assert!(!source.contains(forbidden), "{forbidden}");
        }
    }
    #[test]
    fn automation_adb_wire_errors_timeouts_and_lengths_fail_closed() {
        for reply in [b"BAD!".as_slice(), b"FAIL0004nope", b"FAILffff", b"OK"] {
            assert!(request(&mut Script::new(reply), "host:devices-l").is_err());
        }
        for reply in [b"gggg".as_slice(), b"0008short", b"ffff"] {
            assert!(host_body(&mut Script::new(reply), 10).is_err());
        }
        let mut timed = Script::new(b"OKAY");
        timed.timeout = true;
        assert!(request(&mut timed, "host:devices-l").is_err());
        assert!(request(&mut Script::new(b"OKAY"), &"x".repeat(65536)).is_err());
        assert!(remaining(Instant::now() - Duration::from_secs(1)).is_err());
    }
    #[test]
    fn automation_adb_transport_and_server_generation_bind_before_command() {
        let mut s = Script::new(b"OKAYOKAY");
        open_shell(&mut s, "42", "wm size", || Ok(())).unwrap();
        assert_eq!(
            String::from_utf8(s.written).unwrap(),
            "0014host:transport-id:420014shell,v2,raw:wm size"
        );
        let original = json!({"pid":17,"startedAt":"100","endpoint":"127.0.0.1:5037"});
        let changed = json!({"pid":17,"startedAt":"101","endpoint":"127.0.0.1:5037"});
        assert!(check_server(&original, &original).is_ok());
        assert!(check_server(&original, &changed).is_err());
        assert!(check_server(&Value::Null, &Value::Null).is_err());
        let mut changed = Script::new(b"OKAYOKAY");
        assert!(open_shell(&mut changed, "42", "wm size", || Err(
            "server stopped".into()
        ))
        .is_err());
        assert_eq!(changed.written, b"0014host:transport-id:42");
        for id in ["", "0", "-1", "42:other", "18446744073709551616"] {
            let mut s = Script::new(b"OKAY");
            assert!(open_shell(&mut s, id, "wm size", || Ok(())).is_err());
            assert!(s.written.is_empty());
        }
    }
    #[test]
    fn automation_adb_shell_v2_separates_binary_output_and_requires_success_exit() {
        let mut bytes = packet(1, &[0, 255, 13, 10]);
        bytes.extend(packet(2, b"warning"));
        bytes.extend(packet(3, &[0]));
        let out = shell_output(&mut Script::new(&bytes), None, 4).unwrap();
        assert_eq!(out.stdout, [0, 255, 13, 10]);
        assert_eq!(out.stderr, "warning");
        for bytes in [
            packet(1, b"unconfirmed"),
            packet(3, &[1]),
            packet(3, &[]),
            packet(7, b"unknown"),
            vec![1, 0, 0, 32, 0],
        ] {
            assert!(shell_output(&mut Script::new(&bytes), None, 100).is_err());
        }
        let mut too_big = packet(1, b"12345");
        too_big.extend(packet(3, &[0]));
        assert!(shell_output(&mut Script::new(&too_big), None, 4).is_err());
        let mut s = Script::new(&[]);
        send_input(&mut s, None).unwrap();
        assert_eq!(s.written, packet(4, &[]));
    }
    #[test]
    fn automation_adb_device_rows_preserve_server_and_reject_ambiguous_data() {
        let server = json!({"pid":17,"startedAt":"100"});
        let result=rows(b"emulator-5554 device model:Fixture transport_id:42\nusb-fixture unauthorized transport_id:43\n",&server).unwrap();
        assert_eq!(result[0]["adbServer"], server);
        assert_eq!(result[0]["transportId"], "42");
        assert_eq!(result[0]["connectionType"], "emulator");
        assert_eq!(result[1]["status"], "unauthorized");
        for input in [
            b"same device\nsame device\n".as_slice(),
            b"id unknown\n",
            b"--all device\n",
            &[255],
        ] {
            assert!(rows(input, &server).is_err());
        }
        assert!(rows(&vec![b'a'; 65536], &server).is_err());
        assert!(rows("id device\n".repeat(257).as_bytes(), &server).is_err());
    }
    #[test]
    fn automation_adb_tcp_owner_witness_rejects_other_process_or_socket() {
        let listener = TcpRow {
            state: 2,
            local: 0x0100007f,
            port: 5037,
            remote: 0,
            remote_port: 0,
            pid: 17,
        };
        let connected = TcpRow {
            state: 5,
            local: 0x0100007f,
            port: 5037,
            remote: 0x0100007f,
            remote_port: 60000,
            pid: 17,
        };
        assert_eq!(listener_pid(&[listener, connected]).unwrap(), 17);
        assert!(owns_connection(&[connected], 17, 60000));
        assert!(!owns_connection(&[connected], 18, 60000));
        assert!(!owns_connection(&[connected], 17, 60001));
        assert!(listener_pid(&[]).is_err());
        assert!(listener_pid(&[listener, listener]).is_err());
        let mut bytes = 1u32.to_ne_bytes().to_vec();
        for n in [2u32, 0x0100007f, u16::to_be(5037) as u32, 0, 0, 17] {
            bytes.extend(n.to_ne_bytes());
        }
        let parsed = table_rows(&bytes).unwrap();
        assert_eq!(listener_pid(&parsed).unwrap(), 17);
        assert!(table_rows(&bytes[..27]).is_err());
    }
    #[test]
    fn automation_adb_streams_exact_fixture_file_as_stdin_frames() {
        let dir = std::env::temp_dir().join(format!(
            "spale-adb-wire-fixture-{}",
            crate::core::new_uuid()
        ));
        std::fs::create_dir(&dir).unwrap();
        let path = dir.join("payload");
        std::fs::write(&path, [0, 255, 13, 10]).unwrap();
        let mut s = Script::new(&[]);
        send_input(&mut s, Some(File::open(&path).unwrap())).unwrap();
        let mut expected = packet(0, &[0, 255, 13, 10]);
        expected.extend(packet(4, &[]));
        assert_eq!(s.written, expected);
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
