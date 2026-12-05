use std::cell::RefCell;
use tauri::ipc::{CallbackFn, Channel, InvokeResponseBody, IpcResponse};

const JSON_DIRECT_LIMIT: usize = 8192;
const RAW_DIRECT_LIMIT: usize = 1024;

thread_local! {
    static SEND_ERRORS: RefCell<Vec<Option<tauri::Error>>> = const { RefCell::new(Vec::new()) };
}

struct SendFrame {
    depth: usize,
    finished: bool,
}

impl SendFrame {
    fn enter() -> Self {
        let depth = SEND_ERRORS.with(|stack| {
            let mut stack = stack.borrow_mut();
            let depth = stack.len();
            stack.push(None);
            depth
        });
        Self { depth, finished: false }
    }

    fn finish(mut self) -> Option<tauri::Error> {
        let error = SEND_ERRORS.with(|stack| {
            let mut stack = stack.borrow_mut();
            debug_assert_eq!(stack.len(), self.depth + 1);
            stack.pop().flatten()
        });
        self.finished = true;
        error
    }
}

impl Drop for SendFrame {
    fn drop(&mut self) {
        if !self.finished {
            SEND_ERRORS.with(|stack| stack.borrow_mut().truncate(self.depth));
        }
    }
}

fn record_error(error: tauri::Error) {
    let captured = SEND_ERRORS.with(|stack| {
        let mut stack = stack.borrow_mut();
        if let Some(slot) = stack.last_mut() {
            if slot.is_none() { *slot = Some(error); }
            true
        } else {
            false
        }
    });
    if !captured {
        eprintln!("[channel-delivery] failed outside the application send wrapper");
    }
}

pub(crate) fn send<T: IpcResponse>(channel: &Channel<T>, body: T) -> tauri::Result<()> {
    let frame = SendFrame::enter();
    let native = channel.send(body);
    let intercepted = frame.finish();
    native.and_then(|()| intercepted.map_or(Ok(()), Err))
}

fn delivery_script(callback: CallbackFn, index: usize, body: &InvokeResponseBody) -> tauri::Result<Option<String>> {
    let message = match body {
        InvokeResponseBody::Json(json) if json.len() >= JSON_DIRECT_LIMIT => {
            let _: serde_json::Value = serde_json::from_str(json)?;
            format!("JSON.parse({})", serde_json::to_string(json)?)
        }
        InvokeResponseBody::Raw(bytes) if bytes.len() >= RAW_DIRECT_LIMIT => {
            serde_json::to_string(bytes)?
        }
        _ => return Ok(None),
    };
    Ok(Some(format!(
        "window.__TAURI_INTERNALS__.runCallback({}, {{message:{message},index:{index}}})",
        callback.0,
    )))
}

pub(crate) fn intercept_with(
    callback: CallbackFn,
    index: usize,
    body: &InvokeResponseBody,
    eval: impl FnOnce(&str) -> tauri::Result<()>,
) -> bool {
    match delivery_script(callback, index, body) {
        Ok(None) => false,
        Ok(Some(script)) => {
            if let Err(error) = eval(&script) { record_error(error); }
            true
        }
        Err(error) => {
            record_error(error);
            true
        }
    }
}

pub(crate) fn intercept<R: tauri::Runtime>(
    webview: &tauri::Webview<R>,
    callback: CallbackFn,
    index: usize,
    body: &InvokeResponseBody,
) -> bool {
    intercept_with(callback, index, body, |script| webview.eval(script))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{Arc, atomic::{AtomicBool, Ordering}};

    fn error() -> tauri::Error { std::io::Error::other("synthetic delivery failure").into() }
    fn large() -> InvokeResponseBody { InvokeResponseBody::Raw(vec![23; RAW_DIRECT_LIMIT]) }
    fn intercepted_channel(fail: Arc<AtomicBool>) -> Channel<InvokeResponseBody> {
        Channel::new(move |body| {
            assert!(intercept_with(CallbackFn(7), 0, &body, |_| {
                if fail.load(Ordering::SeqCst) { Err(error()) } else { Ok(()) }
            }));
            Ok(())
        })
    }

    #[test]
    fn exact_thresholds_keep_small_messages_on_tauri_path() {
        for size in [0, 1023, 1024, 8191, 8192, 20000] {
            let raw = InvokeResponseBody::Raw(vec![0; size]);
            assert_eq!(delivery_script(CallbackFn(1), 0, &raw).unwrap().is_some(), size >= 1024);
        }
        for size in [8191, 8192, 8193] {
            let json = InvokeResponseBody::Json(format!("\"{}\"", "x".repeat(size - 2)));
            assert_eq!(delivery_script(CallbackFn(1), 0, &json).unwrap().is_some(), size >= 8192);
        }
    }

    #[test]
    fn eval_failure_reaches_send_caller_and_never_falls_back() {
        let fail = Arc::new(AtomicBool::new(true));
        let channel = intercepted_channel(fail.clone());
        assert!(send(&channel, large()).is_err());
        fail.store(false, Ordering::SeqCst);
        assert!(send(&channel, large()).is_ok());
        fail.store(true, Ordering::SeqCst);
        assert!(send(&channel, large()).is_err());
    }

    #[test]
    fn native_send_error_is_not_replaced_with_success() {
        let channel = Channel::new(|_: InvokeResponseBody| Err(error()));
        assert!(send(&channel, large()).is_err());
        assert!(SEND_ERRORS.with(|s| s.borrow().is_empty()));
    }

    #[test]
    fn nested_sends_cannot_clear_or_contaminate_the_outer_error() {
        for outer_fails in [false, true] {
            let channel = Channel::new(move |body| {
                if outer_fails { record_error(error()); }
                let inner = intercepted_channel(Arc::new(AtomicBool::new(true)));
                assert!(send(&inner, large()).is_err());
                let success = intercepted_channel(Arc::new(AtomicBool::new(false)));
                assert!(send(&success, large()).is_ok());
                assert!(intercept_with(CallbackFn(9), 0, &body, |_| Ok(())));
                Ok(())
            });
            assert_eq!(send(&channel, large()).is_err(), outer_fails);
        }
        assert!(SEND_ERRORS.with(|s| s.borrow().is_empty()));
    }

    #[test]
    fn unwind_and_parallel_threads_leave_no_stale_error() {
        let panic_channel = Channel::new(|_: InvokeResponseBody| { record_error(error()); panic!("synthetic unwind") });
        assert!(std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| send(&panic_channel, large()))).is_err());
        assert!(SEND_ERRORS.with(|s| s.borrow().is_empty()));
        let threads: Vec<_> = [false, true].into_iter().map(|fail| std::thread::spawn(move || {
            let channel = intercepted_channel(Arc::new(AtomicBool::new(fail)));
            for _ in 0..20 { assert_eq!(send(&channel, large()).is_err(), fail); }
            assert!(SEND_ERRORS.with(|s| s.borrow().is_empty()));
        })).collect();
        for thread in threads { thread.join().unwrap(); }
    }

    #[test]
    fn malformed_large_json_fails_before_eval_without_queue_fallback() {
        let channel = Channel::new(|body| {
            assert!(intercept_with(CallbackFn(1), 0, &body, |_| panic!("must not eval invalid JSON")));
            Ok(())
        });
        assert!(send(&channel, InvokeResponseBody::Json("{".repeat(JSON_DIRECT_LIMIT))).is_err());
    }
}
