use serde::Deserialize;

const MAX_FILES: u32 = 256;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Request {
    #[serde(rename = "type")]
    kind: String,
    request_id: String,
    count: u32,
}

fn request(raw: &str) -> Option<Request> {
    if raw.len() > 2048 { return None; }
    let request: Request = serde_json::from_str(raw).ok()?;
    (request.kind == "spale:file-paths"
        && !request.request_id.is_empty()
        && request.request_id.len() <= 128
        && !request.request_id.chars().any(char::is_control)
        && (1..=MAX_FILES).contains(&request.count)).then_some(request)
}

fn trusted_document(label: &str, source: &str, current: &str, development: bool) -> bool {
    if label != "main" && !label.starts_with("float-") { return false; }
    let (Ok(source), Ok(current)) = (url::Url::parse(source), url::Url::parse(current)) else {
        return false;
    };
    source == current && crate::ipc_security::trusted_caller(label, &source, development)
}

#[cfg(windows)]
mod native {
    use super::*;
    use std::{cell::RefCell, collections::HashMap};
    use webview2_com::{
        Microsoft::Web::WebView2::Win32::{
            ICoreWebView2, ICoreWebView2File, ICoreWebView2WebMessageReceivedEventArgs,
            ICoreWebView2WebMessageReceivedEventArgs2,
        },
        WebMessageReceivedEventHandler,
    };
    use windows061::core::{Interface, PCWSTR, PWSTR};

    struct Listener {
        core: ICoreWebView2,
        token: i64,
    }
    impl Drop for Listener {
        fn drop(&mut self) {
            unsafe { let _ = self.core.remove_WebMessageReceived(self.token); }
        }
    }
    thread_local! {
        static LISTENERS: RefCell<HashMap<String, Listener>> = RefCell::new(HashMap::new());
    }

    unsafe fn read_string(
        get: impl FnOnce(*mut PWSTR) -> windows061::core::Result<()>,
    ) -> windows061::core::Result<String> {
        let mut raw = PWSTR::null();
        let result = get(&mut raw);
        let value = webview2_com::take_pwstr(raw);
        result.map(|_| value)
    }

    unsafe fn paths(
        args: &ICoreWebView2WebMessageReceivedEventArgs,
        expected: u32,
    ) -> Result<Vec<String>, &'static str> {
        let args = args.cast::<ICoreWebView2WebMessageReceivedEventArgs2>()
            .map_err(|_| "This WebView2 version cannot read dropped file paths.")?;
        let objects = args.AdditionalObjects()
            .map_err(|_| "Windows did not provide the dropped files.")?;
        let mut count = 0;
        objects.Count(&mut count)
            .map_err(|_| "Windows could not count the dropped files.")?;
        if count != expected || count > MAX_FILES {
            return Err("The dropped file list changed. Drop the files again.");
        }
        Ok((0..count).map(|index| {
            let path = objects.GetValueAtIndex(index)
                .and_then(|object| object.cast::<ICoreWebView2File>())
                .and_then(|file| read_string(|out| file.Path(out)))
                .unwrap_or_default();
            if std::path::Path::new(&path).is_absolute() { path } else { String::new() }
        }).collect())
    }

    unsafe fn receive(
        label: &str,
        core: Option<ICoreWebView2>,
        args: Option<ICoreWebView2WebMessageReceivedEventArgs>,
    ) -> windows061::core::Result<()> {
        let (Some(core), Some(args)) = (core, args) else { return Ok(()) };
        let Ok(source) = read_string(|out| args.Source(out)) else { return Ok(()) };
        let Ok(current) = read_string(|out| core.Source(out)) else { return Ok(()) };
        if !trusted_document(label, &source, &current, cfg!(debug_assertions)) { return Ok(()); }
        let Ok(raw) = read_string(|out| args.TryGetWebMessageAsString(out)) else { return Ok(()) };
        let Some(request) = request(&raw) else { return Ok(()) };
        let response = match paths(&args, request.count) {
            Ok(paths) => serde_json::json!({
                "type": "spale:file-paths-result", "requestId": request.request_id, "paths": paths
            }),
            Err(error) => serde_json::json!({
                "type": "spale:file-paths-result", "requestId": request.request_id,
                "paths": [], "error": error
            }),
        };
        let wide: Vec<u16> = response.to_string().encode_utf16().chain(Some(0)).collect();
        core.PostWebMessageAsJson(PCWSTR(wide.as_ptr()))
    }

    pub fn attach(window: &tauri::WebviewWindow) {
        let label = window.label().to_string();
        if (label != "main" && !label.starts_with("float-"))
            || !crate::ipc_security::app_label(&label) { return; }
        let result = window.with_webview(move |platform| unsafe {
            let Ok(core) = platform.controller().CoreWebView2() else {
                crate::logline("[file-drop] WebView2 controller unavailable");
                return;
            };
            let owner = label.clone();
            let callback = WebMessageReceivedEventHandler::create(Box::new(move |core, args| {
                receive(&owner, core, args)
            }));
            let mut token = 0;
            if let Err(error) = core.add_WebMessageReceived(&callback, &mut token) {
                crate::logline(&format!("[file-drop] listener unavailable: {error}"));
                return;
            }
            LISTENERS.with(|listeners| {
                listeners.borrow_mut().insert(label, Listener { core, token });
            });
        });
        if let Err(error) = result {
            crate::logline(&format!("[file-drop] webview unavailable: {error}"));
        }
    }

    pub fn detach(label: &str) {
        LISTENERS.with(|listeners| { listeners.borrow_mut().remove(label); });
    }

    #[cfg(test)]
    mod smoke { include!("dropped_files_smoke.rs"); }
}

#[cfg(windows)]
pub use native::{attach, detach};

#[cfg(not(windows))]
pub fn attach(_: &tauri::WebviewWindow) {}
#[cfg(not(windows))]
pub fn detach(_: &str) {}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_bounded_file_requests_are_accepted() {
        assert_eq!(request(r#"{"type":"spale:file-paths","requestId":"page-3:drop-1","count":2}"#).unwrap().count, 2);
        for raw in [
            r#"{"type":"other","requestId":"1","count":1}"#,
            r#"{"type":"spale:file-paths","requestId":"","count":1}"#,
            r#"{"type":"spale:file-paths","requestId":"1","count":0}"#,
            r#"{"type":"spale:file-paths","requestId":"1","count":257}"#,
            r#"{"type":"spale:file-paths","requestId":"1","count":-1}"#,
            r#"{"type":"spale:file-paths","requestId":"1","count":1,"paths":["C:/forged.txt"]}"#,
        ] {
            assert!(request(raw).is_none(), "{raw}");
        }
    }

    #[test]
    fn paths_only_return_to_the_same_trusted_app_document() {
        for label in ["main", "float-terminal_1"] {
            for source in ["tauri://localhost/index.html", "http://tauri.localhost/index.html?floating=true"] {
                assert!(trusted_document(label, source, source, false));
            }
        }
        let app = "http://tauri.localhost/index.html";
        for label in ["browser", "overlay", "feedback", "float-", "float-../main"] {
            assert!(!trusted_document(label, app, app, false), "{label}");
        }
        for remote in ["https://example.com/", "http://tauri.localhost.evil/", "file:///C:/test.html", "about:blank"] {
            assert!(!trusted_document("main", remote, remote, false), "{remote}");
            assert!(!trusted_document("main", app, remote, false), "{remote}");
        }
        assert!(!trusted_document("main", app, "http://tauri.localhost/another.html", false));
        let dev = "http://localhost:5180/index.html";
        assert!(trusted_document("main", dev, dev, true));
        assert!(!trusted_document("main", dev, dev, false));
    }
}
