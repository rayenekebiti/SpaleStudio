use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs::{File, OpenOptions};
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, SyncSender};
use std::sync::{Arc, Mutex, OnceLock, Weak};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const CHUNK_BYTES: usize = 16 * 1024;
const RECORD_BYTES: usize = 128 * 1024;
const READ_BYTES: usize = 256 * 1024;
const QUEUE_ENTRIES: usize = 32;
const SYNC_INTERVAL: Duration = Duration::from_secs(1);

#[derive(Clone, Debug, Default, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub archive_id: String,
    pub written_seq: u64,
    pub durable_seq: u64,
    pub written_bytes: u64,
    pub output_bytes: u64,
    pub closed: bool,
    pub error: Option<String>,
    pub checkpoint_seq: Option<u64>,
}

#[derive(Clone, Copy, Debug, Default)]
pub struct Position {
    pub seq: u64,
    pub cursor: u64,
}
struct Order {
    last_output_seq: u64,
    next: u64,
    cursor: u64,
    closed: bool,
}
pub struct Archive {
    id: String,
    order: Mutex<Order>,
    state: Arc<Mutex<Status>>,
    writer: SyncSender<Message>,
}
enum Message {
    Open {
        id: String,
        file: File,
        state: Arc<Mutex<Status>>,
    },
    Record {
        id: String,
        seq: u64,
        text: Vec<u8>,
        output_bytes: usize,
        end: bool,
    },
    Flush {
        id: String,
        state: Arc<Mutex<Status>>,
        reply: SyncSender<Result<Status, String>>,
    },
}
struct Sink {
    file: File,
    state: Arc<Mutex<Status>>,
    dirty: bool,
}

fn states() -> &'static Mutex<HashMap<String, Weak<Mutex<Status>>>> {
    static STATES: OnceLock<Mutex<HashMap<String, Weak<Mutex<Status>>>>> = OnceLock::new();
    STATES.get_or_init(|| Mutex::new(HashMap::new()))
}
fn root() -> PathBuf {
    crate::core::user_data_path().join("terminal-history")
}
fn path_at(root: &Path, id: &str) -> Result<PathBuf, String> {
    if id.is_empty()
        || id.len() > 120
        || !id.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-')
    {
        return Err("Invalid terminal archive identity".into());
    }
    Ok(root.join(format!("{id}.jsonl")))
}
fn writer() -> Result<SyncSender<Message>, String> {
    static WRITER: OnceLock<Result<SyncSender<Message>, String>> = OnceLock::new();
    WRITER
        .get_or_init(|| {
            let (tx, rx) = mpsc::sync_channel(QUEUE_ENTRIES);
            std::thread::Builder::new()
                .name("terminal-archive".into())
                .spawn(move || run(rx))
                .map_err(|e| e.to_string())?;
            Ok(tx)
        })
        .clone()
}
fn fail(state: &Arc<Mutex<Status>>, error: impl ToString) {
    let mut st = state.lock().unwrap_or_else(|e| e.into_inner());
    if st.error.is_none() {
        st.error = Some(error.to_string());
    }
}
fn sync(sink: &mut Sink) -> Result<(), String> {
    if sink.dirty {
        if let Err(error) = sink.file.sync_data() {
            fail(&sink.state, &error);
            return Err(error.to_string());
        }
        let mut st = sink.state.lock().unwrap_or_else(|e| e.into_inner());
        st.durable_seq = st.written_seq;
        st.error = None;
        sink.dirty = false;
    }
    Ok(())
}
fn write_record(
    sink: &mut Sink,
    seq: u64,
    text: &[u8],
    output_bytes: usize,
    end: bool,
) -> Result<(), String> {
    let state = sink.state.lock().unwrap_or_else(|e| e.into_inner()).clone();
    if state.error.is_some() {
        sink.file
            .set_len(state.written_bytes)
            .and_then(|_| sink.file.seek(SeekFrom::Start(state.written_bytes)))
            .map_err(|e| {
                fail(&sink.state, &e);
                e.to_string()
            })?;
    }
    if let Err(error) = sink.file.write_all(text) {
        fail(&sink.state, &error);
        return Err(error.to_string());
    }
    let mut state = sink.state.lock().unwrap_or_else(|e| e.into_inner());
    state.written_seq = seq;
    state.written_bytes += text.len() as u64;
    state.output_bytes += output_bytes as u64;
    state.closed = end;
    state.error = None;
    sink.dirty = true;
    Ok(())
}

fn run(rx: Receiver<Message>) {
    let mut sinks = HashMap::<String, Sink>::new();
    let mut next_sync = Instant::now() + SYNC_INTERVAL;
    let mut retry: Option<Message> = None;
    loop {
        let next = if let Some(record) = retry.take() {
            std::thread::sleep(Duration::from_millis(500));
            Ok(record)
        } else if sinks.is_empty() {
            rx.recv().map_err(|_| RecvTimeoutError::Disconnected)
        } else {
            rx.recv_timeout(next_sync.saturating_duration_since(Instant::now()))
        };
        match next {
            Ok(Message::Open { id, file, state }) => {
                sinks.insert(
                    id,
                    Sink {
                        file,
                        state,
                        dirty: false,
                    },
                );
            }
            Ok(Message::Record {
                id,
                seq,
                text,
                output_bytes,
                end,
            }) => {
                if let Some(sink) = sinks.get_mut(&id) {
                    if write_record(sink, seq, &text, output_bytes, end).is_err() {
                        retry = Some(Message::Record {
                            id,
                            seq,
                            text,
                            output_bytes,
                            end,
                        });
                        continue;
                    }
                    if end {
                        let _ = sync(sink);
                    }
                }
                if end
                    && sinks.get(&id).is_some_and(|sink| {
                        sink.state
                            .lock()
                            .unwrap_or_else(|e| e.into_inner())
                            .error
                            .is_none()
                    })
                {
                    sinks.remove(&id);
                }
            }
            Ok(Message::Flush { id, state, reply }) => {
                let synced = match sinks.get_mut(&id) {
                    Some(sink) => sync(sink),
                    None => Ok(()),
                };
                let result = synced.and_then(|()| {
                    let snapshot = state.lock().unwrap_or_else(|e| e.into_inner()).clone();
                    if let Some(error) = &snapshot.error {
                        Err(error.clone())
                    } else {
                        Ok(snapshot)
                    }
                });
                let _ = reply.send(result);
            }
            Err(RecvTimeoutError::Timeout) => {}
            Err(RecvTimeoutError::Disconnected) => {
                for sink in sinks.values_mut() {
                    let _ = sync(sink);
                }
                break;
            }
        }
        if Instant::now() >= next_sync {
            for sink in sinks.values_mut() {
                let _ = sync(sink);
            }
            sinks.retain(|_, sink| {
                let st = sink.state.lock().unwrap_or_else(|e| e.into_inner());
                !st.closed || sink.dirty || st.error.is_some()
            });
            next_sync = Instant::now() + SYNC_INTERVAL;
        }
    }
}

impl Archive {
    pub fn create(session_id: &str, name: &str, cols: u16, rows: u16) -> Result<Arc<Self>, String> {
        Self::create_at(&root(), session_id, name, cols, rows)
    }
    fn create_at(
        root: &Path,
        session_id: &str,
        name: &str,
        cols: u16,
        rows: u16,
    ) -> Result<Arc<Self>, String> {
        static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_err(|e| e.to_string())?
            .as_nanos();
        let id = format!(
            "{now:x}-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
        );
        std::fs::create_dir_all(root).map_err(|e| format!("Terminal history folder: {e}"))?;
        let file = OpenOptions::new()
            .create_new(true)
            .write(true)
            .open(path_at(root, &id)?)
            .map_err(|e| format!("Terminal history could not be created: {e}"))?;
        let state = Arc::new(Mutex::new(Status {
            archive_id: id.clone(),
            ..Status::default()
        }));
        let writer = writer()?;
        writer
            .send(Message::Open {
                id: id.clone(),
                file,
                state: Arc::clone(&state),
            })
            .map_err(|e| e.to_string())?;
        let archive = Arc::new(Self {
            id: id.clone(),
            order: Mutex::new(Order {
                last_output_seq: 0,
                next: 1,
                cursor: 0,
                closed: false,
            }),
            state,
            writer,
        });
        {
            let mut map = states().lock().unwrap_or_else(|e| e.into_inner());
            map.retain(|_, state| state.strong_count() > 0);
            map.insert(id, Arc::downgrade(&archive.state));
        }
        archive.append(json!({ "kind": "start", "sessionId": session_id, "name": name.chars().take(512).collect::<String>(),
            "cols": cols, "rows": rows, "version": 1 }), 0, false)?;
        Ok(archive)
    }
    pub fn id(&self) -> &str {
        &self.id
    }
    pub fn status(&self) -> Status {
        self.state.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }
    fn append(&self, mut event: Value, output_bytes: usize, end: bool) -> Result<Position, String> {
        let mut order = self.order.lock().unwrap_or_else(|e| e.into_inner());
        if order.closed {
            return Err("Terminal history is already closed".into());
        }
        while !end && self.status().error.is_some() {
            std::thread::sleep(Duration::from_millis(500));
        }
        let seq = order.next;
        event["seq"] = json!(seq);
        let mut text = serde_json::to_vec(&event).map_err(|e| e.to_string())?;
        text.push(b'\n');
        if text.len() > RECORD_BYTES {
            return Err("Terminal history record exceeds its byte budget".into());
        }
        let cursor = order.cursor + text.len() as u64;
        if self
            .writer
            .send(Message::Record {
                id: self.id.clone(),
                seq,
                text,
                output_bytes,
                end,
            })
            .is_err()
        {
            let error = "Terminal history writer stopped";
            fail(&self.state, error);
            return Err(error.into());
        }
        if output_bytes > 0 {order.last_output_seq=seq;}
        order.next += 1;
        order.closed = end;
        order.cursor = cursor;
        Ok(Position { seq, cursor })
    }
    pub fn output(&self, text: &str) -> Result<Position, String> {
        let mut left = text;
        let mut seq = Position::default();
        while !left.is_empty() {
            let mut n = left.len().min(CHUNK_BYTES);
            while !left.is_char_boundary(n) {
                n -= 1;
            }
            let chunk = &left[..n];
            seq = self.append(json!({ "kind": "output", "data": chunk }), n, false)?;
            left = &left[n..];
        }
        Ok(seq)
    }
    #[cfg(test)]
    pub fn output_sequence(&self) -> u64 {self.order.lock().unwrap_or_else(|e|e.into_inner()).last_output_seq}
    pub fn gui_witness_current(&self, seq:u64) -> bool {
        let order=self.order.lock().unwrap_or_else(|e|e.into_inner());
        seq>0 && seq>=order.last_output_seq && seq<order.next
    }
    pub fn gui_input(&self, request_id: &str, text: &str) -> Result<Position, String> {
        self.append(json!({"kind":"input","data":text,"requestId":request_id,"delivery":"queued"}), 0, false)
    }
    pub fn resize(&self, cols: u16, rows: u16) -> Result<Position, String> {
        self.append(
            json!({ "kind": "resize", "cols": cols, "rows": rows }),
            0,
            false,
        )
    }
    pub fn finish(&self) {
        if !self.order.lock().unwrap_or_else(|e| e.into_inner()).closed {
            let _ = self.append(json!({ "kind": "end" }), 0, true);
        }
    }
    pub fn wait_closed_and_flush(&self, timeout: Duration) -> Result<Status, String> {
        let deadline = Instant::now() + timeout;
        loop {
            let state = self.status();
            if let Some(error) = state.error { return Err(error); }
            if state.closed { break; }
            let left = deadline.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return Err("Terminal stopped; its final history is still draining. Wait briefly before reopening.".into());
            }
            std::thread::sleep(left.min(Duration::from_millis(10)));
        }
        let (reply, receive) = mpsc::sync_channel(1);
        self.writer.try_send(Message::Flush { id:self.id.clone(),state:Arc::clone(&self.state),reply })
            .map_err(|_| "Terminal stopped; its history writer is busy. Wait briefly before reopening.".to_string())?;
        receive.recv_timeout(deadline.saturating_duration_since(Instant::now()))
            .map_err(|_| "Terminal stopped; its final history sync is still pending. Wait briefly before reopening.".to_string())?
    }

    pub fn flush(&self) -> Result<Status, String> {
        let _order = self.order.lock().unwrap_or_else(|e| e.into_inner());
        let (tx, rx) = mpsc::sync_channel(1);
        if let Some(error) = self.status().error {
            return Err(error);
        }
        self.writer
            .try_send(Message::Flush {
                id: self.id.clone(),
                state: Arc::clone(&self.state),
                reply: tx,
            })
            .map_err(|_| "Terminal history writer is busy; keep the renderer state".to_string())?;
        rx.recv_timeout(Duration::from_secs(5))
            .map_err(|_| "Terminal history sync timed out; keep the renderer state".to_string())?
    }
}
impl Drop for Archive {
    fn drop(&mut self) {
        self.finish();
    }
}

pub fn read(id: &str, cursor: u64, max_bytes: usize) -> Result<Value, String> {
    read_at(&root(), id, cursor, max_bytes)
}
fn read_at(root: &Path, id: &str, cursor: u64, max_bytes: usize) -> Result<Value, String> {
    let mut file = File::open(path_at(root, id)?).map_err(|e| e.to_string())?;
    let length = file.metadata().map_err(|e| e.to_string())?.len();
    if cursor > length {
        return Err("Terminal history cursor is beyond the archive".into());
    }
    if cursor > 0 {
        file.seek(SeekFrom::Start(cursor - 1))
            .map_err(|e| e.to_string())?;
        let mut prior = [0];
        file.read_exact(&mut prior).map_err(|e| e.to_string())?;
        if prior[0] != b'\n' {
            return Err("Terminal history cursor must be a record boundary".into());
        }
    }
    file.seek(SeekFrom::Start(cursor))
        .map_err(|e| e.to_string())?;
    let mut reader = BufReader::with_capacity(16 * 1024, file);
    let limit = max_bytes.clamp(1, READ_BYTES);
    let mut consumed = 0usize;
    let mut records = Vec::new();
    let mut required_bytes = None;
    loop {
        let mut line = Vec::new();
        let n = reader
            .by_ref()
            .take((RECORD_BYTES + 1) as u64)
            .read_until(b'\n', &mut line)
            .map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        if n > RECORD_BYTES {
            return Err("Terminal history contains an oversized record".into());
        }
        if !line.ends_with(b"\n") {
            break;
        }
        if consumed + n > limit {
            if records.is_empty() {
                required_bytes = Some(n);
            }
            break;
        }
        let mut record: Value = serde_json::from_slice(&line)
            .map_err(|e| format!("Terminal history record is invalid: {e}"))?;
        consumed += n;
        record["endCursor"] = json!(cursor + consumed as u64);
        records.push(record);
        if consumed == limit {
            break;
        }
    }
    Ok(
        json!({ "archiveId": id, "records": records, "cursor": cursor, "nextCursor": cursor + consumed as u64,
        "bytes": consumed, "fileBytes": length, "eof": cursor + consumed as u64 == length, "requiredBytes": required_bytes }),
    )
}
pub fn read_tail(id: &str, before: Option<u64>, max_bytes: usize) -> Result<Value, String> {
    read_tail_at(&root(), id, before, max_bytes)
}
fn read_tail_at(root: &Path, id: &str, before: Option<u64>, max_bytes: usize) -> Result<Value, String> {
    let mut file = File::open(path_at(root, id)?).map_err(|e| e.to_string())?;
    let length = file.metadata().map_err(|e| e.to_string())?.len();
    let requested_end = before.unwrap_or(length);
    if requested_end > length { return Err("Terminal history cursor is beyond the archive".into()); }
    if before.is_some() && requested_end > 0 {
        file.seek(SeekFrom::Start(requested_end - 1)).map_err(|e| e.to_string())?;
        let mut prior = [0u8]; file.read_exact(&mut prior).map_err(|e| e.to_string())?;
        if prior[0] != b'\n' { return Err("Terminal history cursor must be a record boundary".into()); }
    }
    let limit = max_bytes.clamp(1, READ_BYTES);
    let window = limit + 2 * RECORD_BYTES + 1;
    let scan_start = requested_end.saturating_sub(window as u64);
    file.seek(SeekFrom::Start(scan_start)).map_err(|e| e.to_string())?;
    let mut tail = Vec::with_capacity(window.min(requested_end as usize));
    file.take(requested_end - scan_start).read_to_end(&mut tail).map_err(|e| e.to_string())?;
    let complete_end = tail.iter().rposition(|b| *b == b'\n').map(|i| i + 1).unwrap_or(0);
    if tail.len() - complete_end > RECORD_BYTES { return Err("Terminal history contains an oversized trailing record".into()); }
    let mut begin = complete_end;
    let mut required_bytes = None;
    loop {
        if begin == 0 { break; }
        let previous = tail[..begin - 1].iter().rposition(|b| *b == b'\n').map(|i| i + 1);
        let record_start = match previous { Some(i) => i, None if scan_start == 0 => 0, None => break };
        let record_bytes = begin - record_start;
        if record_bytes > RECORD_BYTES { return Err("Terminal history contains an oversized record".into()); }
        if complete_end - record_start > limit {
            if begin == complete_end { required_bytes = Some(record_bytes); }
            break;
        }
        begin = record_start;
    }
    let cursor = scan_start + begin as u64;
    let end_cursor = scan_start + complete_end as u64;
    let mut end = cursor;
    let mut records = Vec::new();
    for line in tail[begin..complete_end].split_inclusive(|b| *b == b'\n') {
        let mut record: Value = serde_json::from_slice(line).map_err(|e| format!("Terminal history record is invalid: {e}"))?;
        end += line.len() as u64; record["endCursor"] = json!(end); records.push(record);
    }
    Ok(json!({"archiveId":id,"records":records,"cursor":cursor,"nextCursor":end_cursor,
        "bytes":complete_end-begin,"fileBytes":length,"eof":end_cursor==length,
        "requiredBytes":required_bytes,"moreBefore":cursor>0,"trailingBytes":requested_end-end_cursor}))
}

pub fn status(id: &str) -> Result<Value, String> {
    status_at(&root(), id)
}
fn status_at(root: &Path, id: &str) -> Result<Value, String> {
    let state = states()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get(id)
        .and_then(Weak::upgrade);
    if let Some(state) = state {
        let state = state.lock().unwrap_or_else(|e| e.into_inner()).clone();
        let mut result = json!(state);
        result["writerActive"] = json!(!state.closed);
        return Ok(result);
    }
    let path = path_at(root, id)?;
    let mut file = File::open(path).map_err(|e| e.to_string())?;
    let bytes = file.metadata().map_err(|e| e.to_string())?.len();
    let start = bytes.saturating_sub((2 * RECORD_BYTES + 1) as u64);
    file.seek(SeekFrom::Start(start))
        .map_err(|e| e.to_string())?;
    let mut tail = Vec::new();
    file.take((2 * RECORD_BYTES + 1) as u64)
        .read_to_end(&mut tail)
        .map_err(|e| e.to_string())?;
    let end = tail
        .iter()
        .rposition(|c| *c == b'\n')
        .ok_or("Terminal archive has no complete record")?;
    let begin = tail[..end]
        .iter()
        .rposition(|c| *c == b'\n')
        .map(|at| at + 1)
        .unwrap_or(0);
    let last: Value = serde_json::from_slice(&tail[begin..end]).map_err(|e| e.to_string())?;
    let written = start + end as u64 + 1;
    Ok(
        json!({ "archiveId": id, "writtenBytes": written, "writtenSeq": last["seq"], "durableSeq": null,
        "writerActive": false, "closed": last["kind"] == "end", "trailingBytes": bytes - written, "error": null }),
    )
}
pub fn flush(id: &str) -> Result<Value, String> {
    flush_at(&root(), id)
}
fn flush_at(root: &Path, id: &str) -> Result<Value, String> {
    let live = states()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get(id)
        .and_then(Weak::upgrade);
    if live.is_none() {
        OpenOptions::new()
            .read(true)
            .write(true)
            .open(path_at(root, id)?)
            .map_err(|e| e.to_string())?
            .sync_data()
            .map_err(|e| e.to_string())?;
        let mut state = status_at(root, id)?;
        state["durableSeq"] = state["writtenSeq"].clone();
        return Ok(state);
    }
    let (tx, rx) = mpsc::sync_channel(1);
    let live = live.ok_or("Terminal archive status vanished")?;
    if let Some(error) = live.lock().unwrap_or_else(|e| e.into_inner()).error.clone() {
        return Err(error);
    }
    writer()?
        .try_send(Message::Flush {
            id: id.to_string(),
            state: live,
            reply: tx,
        })
        .map_err(|_| "Terminal history writer is busy; keep the renderer state".to_string())?;
    let status = rx
        .recv_timeout(Duration::from_secs(5))
        .map_err(|_| "Terminal history sync timed out; keep the renderer state".to_string())??;
    let mut result = json!(status);
    result["writerActive"] = json!(!status.closed);
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    struct Scratch(PathBuf);
    impl Scratch {
        fn new() -> Self {
            let p = std::env::temp_dir().join(format!(
                "spale-terminal-archive-{}-{}",
                std::process::id(),
                SystemTime::now()
                    .duration_since(UNIX_EPOCH)
                    .unwrap()
                    .as_nanos()
            ));
            std::fs::create_dir_all(&p).unwrap();
            Self(p)
        }
    }
    impl Drop for Scratch {
        fn drop(&mut self) {
            if let (Ok(path), Ok(temp)) =
                (self.0.canonicalize(), std::env::temp_dir().canonicalize())
            {
                if path.starts_with(temp)
                    && path
                        .file_name()
                        .unwrap()
                        .to_string_lossy()
                        .starts_with("spale-terminal-archive-")
                {
                    let _ = std::fs::remove_dir_all(path);
                }
            }
        }
    }
    #[test]
    fn crash_ended_archive_is_durable_without_an_active_writer() {
        let root = Scratch::new();
        let id = "interrupted-run";
        let complete = b"{\"kind\":\"start\",\"seq\":1}\n{\"kind\":\"output\",\"seq\":2,\"data\":\"kept\"}\n";
        let original = [complete.as_slice(), b"{partial"].concat();
        let path = path_at(&root.0,id).unwrap();
        std::fs::write(&path,&original).unwrap();
        let status = flush_at(&root.0,id).unwrap();
        assert_eq!(status["writerActive"],false);
        assert_eq!(status["closed"],false);
        assert_eq!(status["durableSeq"],2);
        assert_eq!(status["writtenBytes"],complete.len());
        assert_eq!(status["trailingBytes"],8);
        assert_eq!(std::fs::read(path).unwrap(),original);
        let live = Archive::create_at(&root.0,"live-proof","Test",80,24).unwrap();
        assert_eq!(flush_at(&root.0,live.id()).unwrap()["writerActive"],true);
        live.finish();live.flush().unwrap();
        assert_eq!(flush_at(&root.0,live.id()).unwrap()["writerActive"],false);
    }
    #[test]
    fn unicode_output_resize_and_close_are_ordered_and_paged_without_loss() {
        let root = Scratch::new();
        let archive = Archive::create_at(&root.0, "t1", "Test", 120, 40).unwrap();
        let output = "α🦀\u{1b}[31mhello\r\n".repeat(20_000);
        archive.output(&output).unwrap();
        archive.resize(80, 24).unwrap();
        archive.output("AFTER RESIZE").unwrap();
        archive.finish();
        let st = archive.flush().unwrap();
        assert!(st.closed);
        assert_eq!(st.durable_seq, st.written_seq);
        let (mut cursor, mut seq, mut recovered, mut resize_seen) = (0, 0, String::new(), false);
        loop {
            let page = read_at(&root.0, archive.id(), cursor, READ_BYTES).unwrap();
            assert!(page["bytes"].as_u64().unwrap() <= READ_BYTES as u64);
            for record in page["records"].as_array().unwrap() {
                seq += 1;
                assert_eq!(record["seq"], seq);
                if record["kind"] == "resize" {
                    assert_eq!(recovered, output);
                    resize_seen = true;
                }
                if let Some(text) = record["data"].as_str() {
                    recovered.push_str(text);
                }
            }
            let next = page["nextCursor"].as_u64().unwrap();
            if page["eof"] == true {
                break;
            }
            assert!(next > cursor);
            cursor = next;
        }
        assert!(resize_seen);
        assert_eq!(recovered, output + "AFTER RESIZE");
    }
    #[test]
    fn read_budget_and_path_boundaries_are_enforced() {
        let root = Scratch::new();
        let archive = Archive::create_at(&root.0, "t2", "Test", 80, 24).unwrap();
        archive.output(&"x".repeat(32_000)).unwrap();
        archive.finish();
        archive.flush().unwrap();
        let page = read_at(&root.0, archive.id(), 0, 1).unwrap();
        assert_eq!(page["nextCursor"], 0);
        assert!(page["requiredBytes"].as_u64().unwrap() > 1);
        assert!(read_at(&root.0, archive.id(), 3, READ_BYTES).is_err());
        assert!(read_at(&root.0, "../outside", 0, READ_BYTES).is_err());
    }
    #[test]
    fn writer_failure_never_acknowledges_and_retry_keeps_exactly_one_record() {
        let root = Scratch::new();
        let path = root.0.join("readonly");
        drop(File::create(&path).unwrap());
        let state = Arc::new(Mutex::new(Status::default()));
        let mut sink = Sink {
            file: File::open(&path).unwrap(),
            state: Arc::clone(&state),
            dirty: false,
        };
        let record = b"{\"seq\":1}\n";
        assert!(write_record(&mut sink, 1, record, 0, false).is_err());
        assert_eq!(state.lock().unwrap().durable_seq, 0);
        assert_eq!(state.lock().unwrap().written_bytes, 0);
        assert!(state.lock().unwrap().error.is_some());
        sink.file = OpenOptions::new().write(true).open(&path).unwrap();
        write_record(&mut sink, 1, record, 0, false).unwrap();
        sync(&mut sink).unwrap();
        assert_eq!(state.lock().unwrap().durable_seq, 1);
        assert_eq!(std::fs::read(&path).unwrap(), record);
    }

    #[test]
    fn never_mounted_terminal_can_restore_from_its_initial_state_and_full_stream() {
        let root = Scratch::new();
        let archive = Archive::create_at(&root.0, "unmounted", "Never mounted", 100, 30).unwrap();
        archive.output("initial \u{1b}[31mred").unwrap();
        archive.resize(80, 24).unwrap();
        archive.output("later").unwrap();
        archive.finish();
        archive.flush().unwrap();
        let checkpoint = restore_at(&root.0, archive.id()).unwrap();
        assert_eq!(checkpoint["data"], "");
        assert_eq!(checkpoint["cols"], 100);
        assert_eq!(checkpoint["rows"], 30);
        assert_eq!(checkpoint["source"], "start");
        let page = read_at(
            &root.0,
            archive.id(),
            checkpoint["cursor"].as_u64().unwrap(),
            READ_BYTES,
        )
        .unwrap();
        assert_eq!(page["records"][0]["data"], "initial \u{1b}[31mred");
        assert_eq!(page["records"][1]["kind"], "resize");
        assert_eq!(page["records"][2]["data"], "later");
    }

    #[test]
    fn flush_json_is_an_atomic_durable_boundary_even_if_more_output_writes_before_receipt() {
        let root = Scratch::new();
        let archive = Archive::create_at(&root.0, "atomic", "Contract", 80, 24).unwrap();
        let first = archive.output("first").unwrap();
        let (reply, receive) = mpsc::sync_channel(1);
        archive
            .writer
            .send(Message::Flush {
                id: archive.id.clone(),
                state: Arc::clone(&archive.state),
                reply,
            })
            .unwrap();
        let second = archive.output("second").unwrap();
        let deadline = Instant::now() + Duration::from_secs(2);
        while archive.status().written_seq < second.seq {
            assert!(Instant::now() < deadline);
            std::thread::sleep(Duration::from_millis(1));
        }
        let payload = json!(receive
            .recv_timeout(Duration::from_secs(2))
            .unwrap()
            .unwrap());
        assert_eq!(payload["archiveId"], archive.id());
        assert_eq!(payload["writtenSeq"], first.seq);
        assert_eq!(payload["durableSeq"], first.seq);
        assert_eq!(payload["writtenBytes"], first.cursor);
        assert!(payload["error"].is_null());
        let page = read_at(&root.0, archive.id(), 0, READ_BYTES).unwrap();
        let records = page["records"].as_array().unwrap();
        assert_eq!(
            records.iter().find(|r| r["seq"] == first.seq).unwrap()["endCursor"],
            first.cursor
        );
        assert_eq!(
            records.iter().find(|r| r["seq"] == second.seq).unwrap()["endCursor"],
            second.cursor
        );
        archive.finish();
        archive.flush().unwrap();
    }

    #[test]
    fn detached_crash_archive_reports_complete_prefix_after_a_large_partial_record() {
        let root = Scratch::new();
        let id = "detached-crash-probe";
        let path = path_at(&root.0, id).unwrap();
        let mut first =
            serde_json::to_vec(&json!({"seq":1,"kind":"output","data":"x".repeat(120_000)}))
                .unwrap();
        first.push(b'\n');
        let mut bytes = first.clone();
        bytes.extend_from_slice(b"{\"seq\":2,\"kind\":\"output\",\"data\":\"");
        bytes.extend(std::iter::repeat_n(b'y', 128_000));
        std::fs::write(&path, &bytes).unwrap();
        let state = flush_at(&root.0, id).unwrap();
        assert_eq!(state["writtenSeq"], 1);
        assert_eq!(state["durableSeq"], 1);
        assert_eq!(state["writtenBytes"], first.len());
        assert_eq!(state["trailingBytes"], bytes.len() - first.len());
        assert_eq!(
            std::fs::metadata(path).unwrap().len(),
            bytes.len() as u64,
            "recovery must never delete history bytes"
        );
    }

    #[test]
    fn parser_checkpoint_preserves_inherited_archive_ids_and_rejects_invalid_metadata() {
        let root = Scratch::new();
        let archive = Archive::create_at(&root.0, "t4", "Inherited checkpoint", 100, 30).unwrap();
        let before = archive.output("current output").unwrap();
        let input = json!({"archiveId":archive.id(),"seq":before.seq,"cursor":before.cursor,
            "cols":100,"rows":30,"data":"inherited and current output","historyArchiveIds":["older-run","previous-run"]});
        checkpoint_at(&root.0,&input).unwrap();
        assert_eq!(restore_at(&root.0,archive.id()).unwrap()["historyArchiveIds"], input["historyArchiveIds"]);
        for invalid in [json!(null), json!("older-run"), json!(["../escape"]), json!([archive.id()]), json!(["same","same"]), json!([12]), json!(vec!["run";CHECKPOINT_HISTORY_IDS+1])] {
            let mut bad=input.clone(); bad["historyArchiveIds"]=invalid;
            assert!(checkpoint_at(&root.0,&bad).is_err());
        }
        assert_eq!(restore_at(&root.0,archive.id()).unwrap()["historyArchiveIds"],input["historyArchiveIds"],"invalid input leaves saved checkpoint unchanged");
        let mut corrupt=restore_at(&root.0,archive.id()).unwrap();
        corrupt["historyArchiveIds"]=json!(["../escape"]);
        std::fs::write(root.0.join(format!("{}.checkpoint.json",archive.id())),serde_json::to_vec(&corrupt).unwrap()).unwrap();
        assert!(restore_at(&root.0,archive.id()).is_err());
        archive.finish(); archive.flush().unwrap();
    }

    #[test]
    fn parser_checkpoint_is_durable_and_restores_with_the_exact_subsequent_range() {
        let root = Scratch::new();
        let archive = Archive::create_at(&root.0, "t3", "Checkpoint", 100, 30).unwrap();
        let before = archive.output("before 🦀").unwrap();
        archive.resize(80, 24).unwrap();
        archive.output("after α").unwrap();
        let input = json!({ "archiveId": archive.id(), "seq": before.seq, "cursor": before.cursor,
            "cols": 100, "rows": 30, "data": "\u{1b}[31mbefore 🦀" });
        checkpoint_at(&root.0, &input).unwrap();
        let restored = restore_at(&root.0, archive.id()).unwrap();
        assert_eq!(restored["data"], input["data"]);
        assert_eq!(restored["cursor"], before.cursor);
        let tail = read_at(&root.0, archive.id(), before.cursor, READ_BYTES).unwrap();
        let records = tail["records"].as_array().unwrap();
        assert_eq!(records[0]["kind"], "resize");
        assert_eq!(records[1]["data"], "after α");
        assert!(archive.status().durable_seq >= before.seq);
        let mut wrong = input.clone();
        wrong["cursor"] = json!(before.cursor - 1);
        assert!(checkpoint_at(&root.0, &wrong).is_err());
        wrong = input.clone();
        wrong["seq"] = json!(before.seq + 1);
        assert!(checkpoint_at(&root.0, &wrong).is_err());
        assert_eq!(
            restore_at(&root.0, archive.id()).unwrap()["data"],
            input["data"],
            "bad checkpoints never replace a good one"
        );
        archive.finish();
        archive.flush().unwrap();
    }
}

const CHECKPOINT_BYTES: usize = 16 * 1024 * 1024;
const CHECKPOINT_HISTORY_IDS: usize = 1024;

fn checkpoint_history_ids(input: &Value, current: &str) -> Result<Option<Vec<String>>, String> {
    let Some(value) = input.get("historyArchiveIds") else { return Ok(None); };
    let ids = value.as_array().filter(|ids| ids.len() <= CHECKPOINT_HISTORY_IDS)
        .ok_or("Invalid terminal checkpoint inherited history")?;
    let mut seen = std::collections::HashSet::new();
    let mut result = Vec::with_capacity(ids.len());
    for value in ids {
        let id = value.as_str().filter(|id| !id.is_empty() && id.len() <= 120
            && id.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-'))
            .ok_or("Invalid terminal checkpoint inherited archive identity")?;
        if id == current || !seen.insert(id) {
            return Err("Terminal checkpoint inherited history contains duplicate archives".into());
        }
        result.push(id.to_string());
    }
    Ok(Some(result))
}

pub fn checkpoint(input: &Value) -> Result<Value, String> {
    checkpoint_at(&root(), input)
}
fn checkpoint_at(root: &Path, input: &Value) -> Result<Value, String> {
    static GATE: Mutex<()> = Mutex::new(());
    let _gate = GATE.lock().unwrap_or_else(|e| e.into_inner());
    let id = input["archiveId"]
        .as_str()
        .ok_or("Missing terminal archive identity")?;
    let seq = input["seq"]
        .as_u64()
        .filter(|n| *n > 0)
        .ok_or("Missing terminal sequence")?;
    let cursor = input["cursor"]
        .as_u64()
        .filter(|n| *n > 0)
        .ok_or("Missing terminal cursor")?;
    let data = input["data"]
        .as_str()
        .ok_or("Missing terminal parser checkpoint")?;
    if data.len() > CHECKPOINT_BYTES {
        return Err("Terminal checkpoint exceeds 16 MiB; keep this terminal in RAM".into());
    }
    let cols = input["cols"]
        .as_u64()
        .filter(|n| (20..=500).contains(n))
        .ok_or("Invalid terminal checkpoint columns")?;
    let rows = input["rows"]
        .as_u64()
        .filter(|n| (5..=200).contains(n))
        .ok_or("Invalid terminal checkpoint rows")?;
    let history_archive_ids = checkpoint_history_ids(input, id)?;
    let path = path_at(root, id)?;
    let state = flush_at(root, id)?;
    if state["durableSeq"]
        .as_u64()
        .is_some_and(|durable| seq > durable)
    {
        return Err("Terminal output is not durable yet".into());
    }
    if state["checkpointSeq"]
        .as_u64()
        .is_some_and(|saved| seq < saved)
    {
        return Err("A newer terminal checkpoint already exists".into());
    }
    validate_boundary(&path, seq, cursor)?;
    #[derive(serde::Serialize)]
    #[serde(rename_all = "camelCase")]
    struct Checkpoint<'a> {
        version: u32,
        archive_id: &'a str,
        seq: u64,
        cursor: u64,
        cols: u64,
        rows: u64,
        data: &'a str,
        #[serde(skip_serializing_if = "Option::is_none")]
        history_archive_ids: Option<Vec<String>>,
    }
    let snapshot = Checkpoint {
        version: 1,
        archive_id: id,
        seq,
        cursor,
        cols,
        rows,
        data,
        history_archive_ids,
    };
    let destination = path.with_extension("checkpoint.json");
    let temp = path.with_extension("checkpoint.saving");
    let result = (|| {
        let mut file = OpenOptions::new()
            .create(true)
            .truncate(true)
            .write(true)
            .open(&temp)
            .map_err(|e| e.to_string())?;
        serde_json::to_writer(&mut file, &snapshot).map_err(|e| e.to_string())?;
        file.sync_all().map_err(|e| e.to_string())?;
        drop(file);
        std::fs::rename(&temp, &destination).map_err(|e| e.to_string())?;
        Ok::<_, String>(())
    })();
    if result.is_err() {
        let _ = std::fs::remove_file(&temp);
    }
    result?;
    if let Some(state) = states()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get(id)
        .and_then(Weak::upgrade)
    {
        state
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .checkpoint_seq = Some(seq);
    }
    Ok(json!({ "ok": true, "archiveId": id, "seq": seq, "cursor": cursor, "bytes": data.len() }))
}

fn validate_boundary(path: &Path, seq: u64, cursor: u64) -> Result<(), String> {
    let mut file = File::open(path).map_err(|e| e.to_string())?;
    if cursor > file.metadata().map_err(|e| e.to_string())?.len() {
        return Err("Terminal checkpoint is ahead of its transcript".into());
    }
    let start = cursor.saturating_sub(RECORD_BYTES as u64);
    file.seek(SeekFrom::Start(start))
        .map_err(|e| e.to_string())?;
    let mut bytes = vec![0; (cursor - start) as usize];
    file.read_exact(&mut bytes).map_err(|e| e.to_string())?;
    if !bytes.ends_with(b"\n") {
        return Err("Terminal checkpoint cursor is not a record boundary".into());
    }
    let prefix = &bytes[..bytes.len() - 1];
    let record_start = prefix
        .iter()
        .rposition(|c| *c == b'\n')
        .map(|at| at + 1)
        .unwrap_or(0);
    let record: Value =
        serde_json::from_slice(&prefix[record_start..]).map_err(|e| e.to_string())?;
    if record["seq"].as_u64() != Some(seq) {
        return Err("Terminal checkpoint sequence does not match its transcript cursor".into());
    }
    Ok(())
}

pub fn restore(id: &str) -> Result<Value, String> {
    restore_at(&root(), id)
}
fn restore_at(root: &Path, id: &str) -> Result<Value, String> {
    let path = path_at(root, id)?.with_extension("checkpoint.json");
    let file = match File::open(path) {
        Ok(file) => file,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return start_checkpoint(root, id)
        }
        Err(error) => return Err(error.to_string()),
    };
    let max = CHECKPOINT_BYTES * 6 + 4096 + CHECKPOINT_HISTORY_IDS * 123;
    let mut bytes = Vec::new();
    file.take((max + 1) as u64)
        .read_to_end(&mut bytes)
        .map_err(|e| e.to_string())?;
    if bytes.len() > max {
        return Err("Terminal checkpoint file exceeds its byte budget".into());
    }
    let checkpoint: Value = serde_json::from_slice(&bytes).map_err(|e| e.to_string())?;
    if checkpoint["archiveId"] != id
        || checkpoint["version"] != 1
        || checkpoint["data"]
            .as_str()
            .is_none_or(|text| text.len() > CHECKPOINT_BYTES)
    {
        return Err("Terminal checkpoint is invalid".into());
    }
    checkpoint_history_ids(&checkpoint, id)?;
    Ok(checkpoint)
}

fn start_checkpoint(root: &Path, id: &str) -> Result<Value, String> {
    let page = read_at(root, id, 0, RECORD_BYTES)?;
    let start = page["records"]
        .as_array()
        .and_then(|records| records.first())
        .ok_or("Terminal history has no complete start record yet")?;
    if start["kind"] != "start" || start["seq"] != 1 {
        return Err("Terminal history has no valid initial state".into());
    }
    let cols = start["cols"]
        .as_u64()
        .filter(|cols| (20..=500).contains(cols))
        .ok_or("Terminal history has invalid initial columns")?;
    let rows = start["rows"]
        .as_u64()
        .filter(|rows| (5..=200).contains(rows))
        .ok_or("Terminal history has invalid initial rows")?;
    Ok(
        json!({"version":1,"archiveId":id,"seq":start["seq"],"cursor":start["endCursor"],"cols":cols,"rows":rows,"data":"","source":"start"}),
    )
}

#[cfg(test)]
mod tail_tests {
    use super::*;
    struct Fixture(PathBuf);
    impl Fixture {
        fn new() -> Self {
            let root = std::env::temp_dir().join(format!("spale-terminal-tail-{}-{}",std::process::id(),SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos()));
            std::fs::create_dir_all(&root).unwrap(); Self(root)
        }
        fn write(&self, rows:&[Value], partial:&str) {
            let mut file=File::create(self.0.join("tail-fixture.jsonl")).unwrap();
            for row in rows {writeln!(file,"{row}").unwrap();}file.write_all(partial.as_bytes()).unwrap();
        }
    }
    impl Drop for Fixture {fn drop(&mut self){if let(Ok(path),Ok(temp))=(self.0.canonicalize(),std::env::temp_dir().canonicalize()){if path.starts_with(temp)&&path.file_name().unwrap().to_string_lossy().starts_with("spale-terminal-tail-"){let _=std::fs::remove_dir_all(path);}}}}
    #[test]
    fn reverse_pages_cover_each_complete_record_once_in_chronological_page_order() {
        let fixture=Fixture::new();let records=(0..300).map(|i|json!({"seq":i,"kind":"output","data":format!("row {i} {}","abc".repeat(60))})).collect::<Vec<_>>();fixture.write(&records,"");
        let mut before=None;let mut seen=std::collections::HashSet::new();let mut previous_start=u64::MAX;
        loop {let page=read_tail_at(&fixture.0,"tail-fixture",before,2048).unwrap();assert!(page["bytes"].as_u64().unwrap()<=2048);
            let start=page["cursor"].as_u64().unwrap();assert!(start<previous_start);previous_start=start;
            let rows=page["records"].as_array().unwrap();assert!(!rows.is_empty());let mut previous=None;
            for row in rows {let seq=row["seq"].as_u64().unwrap();assert!(seen.insert(seq));if let Some(prior)=previous{assert_eq!(seq,prior+1);}previous=Some(seq);}
            assert_eq!(rows.last().unwrap()["endCursor"],page["nextCursor"]);
            if start==0{assert_eq!(page["moreBefore"],false);break;}before=Some(start);
        }assert_eq!(seen.len(),300);
    }
    #[test]
    fn partial_final_write_is_excluded_then_appears_after_completion() {
        let fixture=Fixture::new();fixture.write(&[json!({"seq":1,"kind":"output","data":"first"})],"{\"seq\":2,\"kind\":\"output\",\"data\":\"par");
        let page=read_tail_at(&fixture.0,"tail-fixture",None,1024).unwrap();assert_eq!(page["records"].as_array().unwrap().len(),1);assert_eq!(page["eof"],false);assert!(page["trailingBytes"].as_u64().unwrap()>0);
        let mut file=OpenOptions::new().append(true).open(fixture.0.join("tail-fixture.jsonl")).unwrap();file.write_all(b"tial\"}\n").unwrap();drop(file);
        let next=read_tail_at(&fixture.0,"tail-fixture",None,1024).unwrap();assert_eq!(next["records"].as_array().unwrap().len(),2);assert_eq!(next["eof"],true);
        let before=read_tail_at(&fixture.0,"tail-fixture",Some(page["nextCursor"].as_u64().unwrap()),1024).unwrap();assert_eq!(before["records"].as_array().unwrap().len(),1);
    }
    #[test]
    fn oversized_page_record_reports_retry_size_without_exceeding_the_budget() {
        let fixture=Fixture::new();fixture.write(&[json!({"seq":1,"kind":"output","data":"x".repeat(4000)})],"");
        let page=read_tail_at(&fixture.0,"tail-fixture",None,100).unwrap();assert_eq!(page["records"],json!([]));assert_eq!(page["bytes"],0);let need=page["requiredBytes"].as_u64().unwrap() as usize;assert!(need>100&&need<RECORD_BYTES);
        let retry=read_tail_at(&fixture.0,"tail-fixture",None,need).unwrap();assert_eq!(retry["records"].as_array().unwrap().len(),1);assert_eq!(retry["cursor"],0);
    }
    #[test]
    fn invalid_reverse_cursors_and_oversized_trailing_records_are_refused() {
        let fixture=Fixture::new();fixture.write(&[json!({"seq":1,"kind":"output","data":"hello"})],"");
        assert!(read_tail_at(&fixture.0,"tail-fixture",Some(3),1024).is_err());assert!(read_tail_at(&fixture.0,"tail-fixture",Some(u64::MAX),1024).is_err());assert!(read_tail_at(&fixture.0,"../elsewhere",None,1024).is_err());
        fixture.write(&[],&"x".repeat(RECORD_BYTES+1));assert!(read_tail_at(&fixture.0,"tail-fixture",None,1024).is_err());
    }
    #[test]
    fn empty_and_still_being_created_archives_do_not_claim_a_complete_record() {
        let fixture=Fixture::new();fixture.write(&[],"");let empty=read_tail_at(&fixture.0,"tail-fixture",None,1024).unwrap();assert_eq!(empty["cursor"],0);assert_eq!(empty["eof"],true);
        fixture.write(&[],"{\"kind\":");let partial=read_tail_at(&fixture.0,"tail-fixture",None,1024).unwrap();assert_eq!(partial["records"],json!([]));assert_eq!(partial["cursor"],0);assert_eq!(partial["moreBefore"],false);assert_eq!(partial["eof"],false);
    }
    #[test]
    fn tail_does_not_parse_or_hydrate_an_old_prefix() {
        let fixture=Fixture::new();let mut file=File::create(fixture.0.join("tail-fixture.jsonl")).unwrap();writeln!(file,"invalid OLD prefix").unwrap();
        let data="tail".repeat(8000);for i in 0..80 {writeln!(file,"{}",json!({"seq":i,"kind":"output","data":data})).unwrap();}drop(file);
        let page=read_tail_at(&fixture.0,"tail-fixture",None,64*1024).unwrap();assert_eq!(page["records"].as_array().unwrap().last().unwrap()["seq"],79);assert_eq!(page["records"].as_array().unwrap().len(),2);assert!(page["cursor"].as_u64().unwrap()>0);
    }
}
