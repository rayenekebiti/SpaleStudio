use sha2::{Digest, Sha256};
use std::collections::VecDeque;


pub struct QueuedInput {
    pub(crate) bytes: Vec<u8>,
    settle_before_submit: bool,
    submits_line: bool,
    completion: Option<std::sync::mpsc::SyncSender<Result<(), String>>>,
    before_write: Option<Box<dyn Fn() -> Result<(), String> + Send>>,
}
impl QueuedInput {
    pub fn raw(bytes: Vec<u8>) -> Self { Self { bytes, settle_before_submit: false, submits_line: false, completion: None, before_write: None } }
    pub fn gui(bytes: Vec<u8>, operator_attributed: bool) -> Self {
        Self { bytes, settle_before_submit: operator_attributed, submits_line: false, completion: None, before_write: None }
    }
    pub fn confirmed(bytes: Vec<u8>) -> (Self, std::sync::mpsc::Receiver<Result<(), String>>) {
        let (tx, rx) = std::sync::mpsc::sync_channel(1);
        (Self { bytes, settle_before_submit: false, submits_line: false, completion: Some(tx), before_write: None }, rx)
    }
    pub(crate) fn pair_interjection(delivery: crate::automation_pair_interjection::Delivery) -> (Self, std::sync::mpsc::Receiver<Result<(), String>>) {
        let (mut input, completion) = Self::confirmed(delivery.line().into_bytes());
        input.before_write = Some(Box::new(move || delivery.validate()));
        input.submits_line = true;
        (input, completion)
    }
    pub(crate) fn for_codex(mut self, codex: bool) -> Self {
        if !codex { return self; }
        let shaped = if self.submits_line { codex_line(&self.bytes) } else { None }
            .or_else(|| end_codex_pastes(&self.bytes));
        if let Some(bytes) = shaped { self.bytes = bytes; }
        self
    }
    pub(crate) fn reviewed_insert(delivery: crate::automation_terminal_insert::Delivery) -> Result<(Self, std::sync::mpsc::Receiver<Result<(), String>>), String> {
        let (mut input, completion) = Self::confirmed(delivery.bytes()?);
        input.before_write = Some(Box::new(move || delivery.validate()));
        Ok((input, completion))
    }
    pub(crate) fn complete(&self, result: &std::io::Result<()>) {
        if let Some(tx) = &self.completion { let _ = tx.try_send(result.as_ref().map(|_| ()).map_err(|e| e.to_string())); }
    }
    pub fn write_to<W: std::io::Write + ?Sized>(
        &self, writer: &mut W, is_live: impl Fn() -> bool,
        settle: impl FnOnce(std::time::Duration),
    ) -> std::io::Result<()> {
        let authority = self.before_write.as_ref().map_or(Ok(()), |check| check())
            .map_err(|error| std::io::Error::new(std::io::ErrorKind::PermissionDenied, format!("PAIR_REFUSED: {error}")));
        let result = if let Err(error) = authority { Err(error) }
        else if self.completion.is_some() && !is_live() {
            Err(std::io::Error::new(std::io::ErrorKind::BrokenPipe, "The terminal closed before paste"))
        } else { self.write_bytes(writer, is_live, settle) };
        self.complete(&result);
        result
    }
    fn write_bytes<W: std::io::Write + ?Sized>(
        &self, writer: &mut W, is_live: impl Fn() -> bool,
        settle: impl FnOnce(std::time::Duration),
    ) -> std::io::Result<()> {
        if !self.settle_before_submit {
            writer.write_all(&self.bytes)?;
            return writer.flush();
        }
        let paste = self.bytes.strip_suffix(b"\r").ok_or_else(||
            std::io::Error::new(std::io::ErrorKind::InvalidInput, "Missing GUI submission"))?;
        if !is_live() { return Ok(()); }
        writer.write_all(paste)?;
        writer.flush()?;
        settle(std::time::Duration::from_millis(if paste.len() >= 1024 { 2000 } else { 500 }));
        if !is_live() { return Ok(()); }
        writer.write_all(b"\r")?;
        writer.flush()
    }
}

#[derive(Default)]
pub struct Requests(VecDeque<(String, [u8; 32], bool)>);
impl Requests {
    pub fn contains(&self, id: &str, digest: &[u8; 32]) -> Result<bool, String> {
        match self.0.iter().find(|(key,_,_)|key==id) {
            Some((_,previous,_)) if previous!=digest=>Err("Request identity was reused for different input".into()),
            Some((_,_,false))=>Err("Input was already queued but history is uncertain. Check the terminal; do not resend.".into()),
            Some(_)=>Ok(true),None=>Ok(false)
        }
    }
    pub fn acknowledge(&mut self, id: &str) {
        if let Some((_, _, ack)) = self.0.iter_mut().find(|(key, _, _)| key == id) {
            *ack = true;
        }
    }
    pub fn insert(&mut self, id: &str, digest: [u8; 32]) {
        if self.0.len() == 64 {
            self.0.pop_front();
        }
        self.0.push_back((id.into(), digest, false));
    }
}
pub fn prepare(text: &str, id: &str, operator_prefix: Option<&str>) -> Result<(Vec<u8>, [u8; 32]), String> {
    if id.len() != 36 || !id.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-') {
        return Err("Invalid input request identity".into());
    }
    if text.trim().is_empty() || text.len() > 16 * 1024 {
        return Err("A message must contain 1 to 16384 bytes".into());
    }
    if text
        .chars()
        .any(|c| c.is_control() && !matches!(c, '\n' | '\t'))
    {
        return Err(
            "Message contains terminal control characters. Use the terminal for interactive keys."
                .into(),
        );
    }
    Ok((
        format!("{}\r", paste(text, operator_prefix)?).into_bytes(),
        Sha256::digest(text.as_bytes()).into(),
    ))
}

pub fn paste(text: &str, operator_prefix: Option<&str>) -> Result<String, String> {
    let Some(prefix) = operator_prefix else {
        return Ok(format!("\x1b[200~{text}\x1b[201~"));
    };
    if prefix.len() > 512 || !prefix.starts_with("[Operator -> ") || !prefix.ends_with("]: ")
        || prefix.chars().any(char::is_control)
        || text.chars().any(|c| c.is_control() && !matches!(c, '\n' | '\t'))
    {
        return Err("Invalid Operator attribution".into());
    }
    let body = text.strip_prefix(prefix).filter(|body| !body.trim().is_empty())
        .ok_or("Operator attribution does not match this message")?;
    Ok(format!("\x1b[200~{prefix}\x1b[201~\x1b[200~{body}\x1b[201~"))
}


pub(crate) const CODEX_END_PASTE: &str = "\x1b[C";
const PASTE_START: &[u8] = b"\x1b[200~";
const PASTE_END: &[u8] = b"\x1b[201~";

pub(crate) fn end_codex_pastes(bytes: &[u8]) -> Option<Vec<u8>> {
    let end_of = |hay: &[u8]| hay.windows(PASTE_END.len()).position(|w| w == PASTE_END);
    end_of(bytes)?;
    let mut out = Vec::with_capacity(bytes.len() + CODEX_END_PASTE.len());
    let mut rest = bytes;
    while let Some(at) = end_of(rest) {
        let (paste, after) = rest.split_at(at + PASTE_END.len());
        out.extend_from_slice(paste);
        if !after.starts_with(PASTE_START) && !after.starts_with(CODEX_END_PASTE.as_bytes()) {
            out.extend_from_slice(CODEX_END_PASTE.as_bytes());
        }
        rest = after;
    }
    out.extend_from_slice(rest);
    Some(out)
}

fn codex_line(line: &[u8]) -> Option<Vec<u8>> {
    let text = line.strip_suffix(b"\r").filter(|text| !text.is_empty() && !text.contains(&0x1b))?;
    Some([PASTE_START, text, PASTE_END, CODEX_END_PASTE.as_bytes(), b"\r"].concat())
}

#[cfg(test)]
mod tests {
    use super::*;
    const ID: &str = "00112233-4455-6677-8899-aabbccddeeff";
    #[test]
    fn automation_pair_guard_runs_at_consumption_and_refusal_writes_zero_bytes() {
        let current=std::sync::Arc::new(std::sync::atomic::AtomicBool::new(true));
        let witness=current.clone();
        let (mut input,completion)=QueuedInput::confirmed(b"approved\r".to_vec());
        input.before_write=Some(Box::new(move||if witness.load(std::sync::atomic::Ordering::SeqCst){Ok(())}else{Err("Pair round or process changed".into())}));
        current.store(false,std::sync::atomic::Ordering::SeqCst);
        let mut written=Vec::new();
        let error=input.write_to(&mut written,||true,|_|{}).unwrap_err();
        assert_eq!(error.kind(),std::io::ErrorKind::PermissionDenied);
        assert!(written.is_empty());
        assert!(completion.recv().unwrap().unwrap_err().starts_with("PAIR_REFUSED:"));
    }
    #[test]
    fn automation_pair_completion_follows_actual_flush_and_io_failure_is_uncertain() {
        struct FailingFlush(Vec<u8>);
        impl std::io::Write for FailingFlush {fn write(&mut self,bytes:&[u8])->std::io::Result<usize>{self.0.extend(bytes);Ok(bytes.len())}fn flush(&mut self)->std::io::Result<()>{Err(std::io::Error::other("fixture flush failed"))}}
        let (mut input,completion)=QueuedInput::confirmed(b"approved\r".to_vec());
        input.before_write=Some(Box::new(||Ok(())));
        assert!(matches!(completion.try_recv(),Err(std::sync::mpsc::TryRecvError::Empty)));
        let mut writer=FailingFlush(Vec::new());assert!(input.write_to(&mut writer,||true,|_|{}).is_err());
        assert_eq!(writer.0,b"approved\r");let error=completion.recv().unwrap().unwrap_err();assert!(!error.starts_with("PAIR_REFUSED:"));
    }
    #[test]
    fn attributed_queue_flushes_pastes_before_waiting_then_submits_once() {
        use std::{cell::RefCell, rc::Rc, io::Write};
        struct Recorder(Rc<RefCell<Vec<String>>>);
        impl Write for Recorder {
            fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
                self.0.borrow_mut().push(format!("write:{}", String::from_utf8_lossy(bytes)));
                Ok(bytes.len())
            }
            fn flush(&mut self) -> std::io::Result<()> { self.0.borrow_mut().push("flush".into()); Ok(()) }
        }
        let events = Rc::new(RefCell::new(Vec::new()));
        let prefix = "[Operator -> Coordinator 1]: ";
        let text = format!("{prefix}C:\\fixture.png\nInspect the fixture");
        let (bytes, _) = prepare(&text, ID, Some(prefix)).unwrap();
        QueuedInput::gui(bytes.clone(), true).write_to(&mut Recorder(events.clone()), || true, |duration| {
            assert_eq!(duration, std::time::Duration::from_millis(500));
            assert_eq!(events.borrow().len(), 2, "paste is written and flushed before waiting");
            assert!(!events.borrow()[0].contains('\r'));
            events.borrow_mut().push("settle".into());
        }).unwrap();
        assert_eq!(*events.borrow(), vec![format!("write:{}", String::from_utf8_lossy(&bytes[..bytes.len()-1])), "flush".into(), "settle".into(), "write:\r".into(), "flush".into()]);
    }
    #[test]
    fn large_gui_paste_settles_before_its_single_submission() {
        let text = "x".repeat(4000); let prefix = "[Operator -> Verifier 1]: ";
        let (bytes, _) = prepare(&format!("{prefix}{text}"), ID, Some(prefix)).unwrap();
        let mut output = Vec::new();
        QueuedInput::gui(bytes.clone(), true).write_to(&mut output, || true, |duration|
            assert_eq!(duration, std::time::Duration::from_secs(2))).unwrap();
        assert_eq!(output, bytes); assert_eq!(output.iter().filter(|&&b|b==b'\r').count(), 1);
    }
    #[test]
    fn queued_raw_and_unattributed_input_keep_immediate_original_bytes() {
        for input in [QueuedInput::raw(b"x\r\x03".to_vec()), QueuedInput::gui(b"paste\r".to_vec(), false)] {
            let mut output = Vec::new();
            input.write_to(&mut output, || false, |_| panic!("ordinary input must never settle")).unwrap();
            assert_eq!(output, input.bytes);
        }
    }
    #[test]
    fn retiring_or_failed_attributed_paste_never_submits_enter() {
        use std::{cell::Cell, io::Write};
        let live = Cell::new(true);
        let mut output = Vec::new();
        QueuedInput::gui(b"paste\r".to_vec(), true).write_to(&mut output, || live.get(), |_| live.set(false)).unwrap();
        assert_eq!(output, b"paste");
        output.clear();
        QueuedInput::gui(b"paste\r".to_vec(), true).write_to(&mut output, || false, |_| panic!("retired before paste")).unwrap();
        assert!(output.is_empty());
        struct Failing;
        impl Write for Failing {
            fn write(&mut self, _: &[u8]) -> std::io::Result<usize> { Err(std::io::ErrorKind::BrokenPipe.into()) }
            fn flush(&mut self) -> std::io::Result<()> { unreachable!() }
        }
        assert!(QueuedInput::gui(b"paste\r".to_vec(), true).write_to(&mut Failing, || true, |_| panic!("failed paste must not wait or submit")).is_err());
        assert!(QueuedInput::gui(b"no enter".to_vec(), true).write_to(&mut Vec::new(), || true, |_| panic!("invalid job")).is_err());
    }

    #[test]
    fn confirmed_paste_acknowledges_flush_not_queue_admission() {
        use std::io::Write;
        let (input, rx) = QueuedInput::confirmed(b"large paste".to_vec());
        struct Recorder<'a>(&'a std::sync::mpsc::Receiver<Result<(), String>>, Vec<u8>);
        impl Write for Recorder<'_> {
            fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
                assert!(self.0.try_recv().is_err()); self.1.extend(bytes); Ok(bytes.len())
            }
            fn flush(&mut self) -> std::io::Result<()> { assert!(self.0.try_recv().is_err()); Ok(()) }
        }
        let mut writer = Recorder(&rx, Vec::new());
        assert!(rx.try_recv().is_err());
        input.write_to(&mut writer, || true, |_| panic!("paste does not submit")).unwrap();
        assert_eq!(writer.1, b"large paste"); assert_eq!(rx.try_recv().unwrap(), Ok(()));
        let (closed, rx) = QueuedInput::confirmed(b"kept out".to_vec());
        let mut output = Vec::new();
        assert!(closed.write_to(&mut output, || false, |_| {}).is_err());
        assert!(output.is_empty()); assert!(rx.try_recv().unwrap().is_err());
    }
    #[test]
    fn framing_is_one_bounded_paste_and_never_an_escape_injection() {
        let (bytes, _) = prepare("hello\nworld\t!", ID, None).unwrap();
        assert_eq!(bytes, b"\x1b[200~hello\nworld\t!\x1b[201~\r");
        for text in ["\x1b[201~danger\r", "hi\r", "hi\0", "hi\u{009b}", ""] {
            assert!(prepare(text, ID, None).is_err());
        }
        assert!(prepare(&"a".repeat(16385), ID, None).is_err());
        assert!(prepare("hi", "../request", None).is_err());
    }
    #[test]
    fn operator_images_are_two_pastes_but_one_enter_and_one_logical_payload() {
        let prefix = "[Operator -> Coordinator 1]: ";
        for body in [r"C:\shots\one.png", "C:\\shots\\one.png\n\"C:\\my shots\\two three.jpg\"\nPlease compare both", "Zašto Ω\nC:\\shots\\one.png"] {
            let text = format!("{prefix}{body}");
            let (bytes, digest) = prepare(&text, ID, Some(prefix)).unwrap();
            assert_eq!(bytes, format!("\x1b[200~{prefix}\x1b[201~\x1b[200~{body}\x1b[201~\r").as_bytes());
            assert_eq!(bytes.iter().filter(|&&b| b == b'\r').count(), 1);
            assert_eq!(digest, prepare(&text, ID, None).unwrap().1, "retry identity covers the unchanged logical message");
            assert_eq!(paste(&text, Some(prefix)).unwrap().as_bytes(), &bytes[..bytes.len()-1], "legacy paste uses the same framing, without submitting");
        }
    }
    #[test]
    fn operator_metadata_must_match_and_never_enables_control_injection() {
        let prefix = "[Operator -> Builder 5]: ";
        for (text, supplied) in [("hello",prefix),("[Operator -> Other]: hello",prefix),(prefix,prefix),("[Operator -> Builder 5]: x\x1b[201~\r",prefix),("x","x"),("[Operator -> B\n]: x","[Operator -> B\n]: ")] {
            assert!(prepare(text, ID, Some(supplied)).is_err());
            assert!(paste(text, Some(supplied)).is_err());
        }
        let plain = "[Operator -> User text]: C:\\shots\\one.png";
        assert_eq!(paste(plain,None).unwrap(),format!("\x1b[200~{plain}\x1b[201~"),"metadata is never inferred from raw text");
    }
    #[test]
    fn codex_gets_each_paste_ended_and_nothing_else_changes() {
        let end = CODEX_END_PASTE;
        let paste = format!("\x1b[200~{}\x1b[201~", "line of a long paste\r".repeat(2500));
        assert_eq!(QueuedInput::raw(paste.clone().into_bytes()).for_codex(true).bytes, format!("{paste}{end}").into_bytes());
        for (bytes, codex) in [(paste.as_str(), false), ("\r", true), ("x", true), (end, true), ("echo hi\r", true), ("\x1b[200~", true)] {
            assert_eq!(QueuedInput::raw(bytes.into()).for_codex(codex).bytes, bytes.as_bytes(), "{bytes:?} {codex}");
        }
        assert_eq!(end_codex_pastes(b"\x1b[200~a\x1b[201~ b \x1b[200~c\x1b[201~\x1b[200~d\x1b[201~\r").unwrap(),
            b"\x1b[200~a\x1b[201~\x1b[C b \x1b[200~c\x1b[201~\x1b[200~d\x1b[201~\x1b[C\r");
        assert_eq!(end_codex_pastes(b"\x1b[200~a\x1b[201~\x1b[C\r").unwrap(), b"\x1b[200~a\x1b[201~\x1b[C\r");
        let (input, _) = QueuedInput::confirmed(b"\x1b[200~x\x1b[201~\r".to_vec());
        assert_eq!(input.for_codex(true).bytes, b"\x1b[200~x\x1b[201~\x1b[C\r");
    }
    #[test]
    fn an_operator_message_to_codex_is_ended_before_its_settled_enter() {
        let prefix = "[Operator -> Verifier 1]: ";
        let (bytes, _) = prepare(&format!("{prefix}{}", "x".repeat(4000)), ID, Some(prefix)).unwrap();
        let mut output = Vec::new();
        let mut settled = None;
        QueuedInput::gui(bytes.clone(), true).for_codex(true)
            .write_to(&mut output, || true, |duration| settled = Some(duration)).unwrap();
        assert_eq!(settled, Some(std::time::Duration::from_secs(2)));
        let mut expected = bytes[..bytes.len() - 1].to_vec();
        expected.extend_from_slice(CODEX_END_PASTE.as_bytes());
        expected.push(b'\r');
        assert_eq!(output, expected, "prefix and body stay one paste, ended once, and one Enter");
    }
    #[test]
    fn a_line_with_its_enter_reaches_codex_as_a_paste_then_enter() {
        let line = || { let (mut input, _) = QueuedInput::confirmed(b"[SpaleStudio automation] review this\r".to_vec()); input.submits_line = true; input };
        assert_eq!(line().for_codex(true).bytes, b"\x1b[200~[SpaleStudio automation] review this\x1b[201~\x1b[C\r");
        assert_eq!(line().for_codex(false).bytes, b"[SpaleStudio automation] review this\r", "other CLIs are typed into as before");
        let (command, _) = QueuedInput::confirmed(b"codex --no-alt-screen\r".to_vec());
        assert_eq!(command.for_codex(true).bytes, b"codex --no-alt-screen\r");
    }
    #[test]
    fn duplicate_ack_is_bounded_and_payload_identity_is_enforced() {
        let mut requests = Requests::default();
        let (_, hash) = prepare("hi", ID, None).unwrap();
        assert!(!requests.contains(ID, &hash).unwrap());
        requests.insert(ID, hash);
        assert!(requests.contains(ID, &hash).is_err());
        requests.acknowledge(ID);
        assert!(requests.contains(ID, &hash).unwrap());
        assert!(requests.contains(ID, &[0; 32]).is_err());
        for n in 0..1000 {
            requests.insert(&n.to_string(), hash);
            assert!(requests.0.len() <= 64);
        }
    }
}
