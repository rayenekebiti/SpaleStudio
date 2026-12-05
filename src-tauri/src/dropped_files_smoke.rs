use super::*;
use std::{
    cell::Cell, path::PathBuf, rc::Rc, sync::mpsc,
    time::{Duration, Instant},
};
use webview2_com::{
    CallDevToolsProtocolMethodCompletedHandler,
    CreateCoreWebView2ControllerCompletedHandler,
    CreateCoreWebView2EnvironmentCompletedHandler,
    ExecuteScriptCompletedHandler, NavigationCompletedEventHandler,
    Microsoft::Web::WebView2::Win32::{
        CreateCoreWebView2EnvironmentWithOptions, ICoreWebView2Controller,
        ICoreWebView2EnvironmentOptions, ICoreWebView2_3,
        COREWEBVIEW2_HOST_RESOURCE_ACCESS_KIND_DENY_CORS,
    },
};
use windows061::{
    core::{w, HSTRING},
    Win32::{
        Foundation::{E_POINTER, HWND, RECT},
        System::Com::{CoInitializeEx, CoUninitialize, COINIT_APARTMENTTHREADED},
        UI::WindowsAndMessaging::{
            CreateWindowExW, DestroyWindow, DispatchMessageW, MsgWaitForMultipleObjects,
            PeekMessageW, TranslateMessage, MSG, PM_REMOVE, QS_ALLINPUT,
            WINDOW_EX_STYLE, WS_OVERLAPPED,
        },
    },
};

fn pump<T>(rx: &mpsc::Receiver<T>, stage: &str) -> T {
    let deadline = Instant::now() + Duration::from_secs(20);
    loop {
        if let Ok(value) = rx.try_recv() { return value; }
        assert!(Instant::now() < deadline, "WebView2 smoke timed out: {stage}");
        unsafe {
            let mut message = MSG::default();
            while PeekMessageW(&mut message, None, 0, 0, PM_REMOVE).as_bool() {
                let _ = TranslateMessage(&message);
                DispatchMessageW(&message);
            }
            MsgWaitForMultipleObjects(None, false, 10, QS_ALLINPUT);
        }
    }
}

unsafe fn evaluate(core: &ICoreWebView2, script: &str) {
    let (tx, rx) = mpsc::channel();
    core.ExecuteScript(&HSTRING::from(script),
        &ExecuteScriptCompletedHandler::create(Box::new(move |result, value| {
            let _ = tx.send(result.map(|_| value));
            Ok(())
        }))).unwrap();
    pump(&rx, "ExecuteScript").unwrap();
}

unsafe fn devtools(core: &ICoreWebView2, method: &str, params: serde_json::Value) -> serde_json::Value {
    let (tx, rx) = mpsc::channel();
    core.CallDevToolsProtocolMethod(&HSTRING::from(method), &HSTRING::from(params.to_string()),
        &CallDevToolsProtocolMethodCompletedHandler::create(Box::new(move |result, value| {
            let _ = tx.send(result.map(|_| value));
            Ok(())
        }))).unwrap();
    serde_json::from_str(&pump(&rx, method).unwrap()).unwrap()
}

struct Fixture {
    controller: Option<ICoreWebView2Controller>,
    window: Option<HWND>,
    root: PathBuf,
}
impl Drop for Fixture {
    fn drop(&mut self) {
        unsafe {
            if let Some(controller) = self.controller.take() { let _ = controller.Close(); }
            if let Some(window) = self.window.take() { let _ = DestroyWindow(window); }
            CoUninitialize();
        }
        let temp = std::fs::canonicalize(std::env::temp_dir()).unwrap();
        if let Ok(root) = std::fs::canonicalize(&self.root) {
            if root.parent() == Some(temp.as_path()) &&
                root.file_name().is_some_and(|name| name.to_string_lossy().starts_with("spale-file-drop-smoke-")) {
                let deadline = Instant::now() + Duration::from_secs(3);
                while std::fs::remove_dir_all(&root).is_err() && root.exists() && Instant::now() < deadline {
                    std::thread::sleep(Duration::from_millis(50));
                }
                if root.exists() { eprintln!("WebView2 profile still closing: {}", root.display()); }
            }
        }
    }
}

#[test]
#[ignore = "Launches an isolated hidden WebView2 runtime; run explicitly on Windows."]
fn real_file_paths_coexist_with_wry_handler() {
    unsafe {
        CoInitializeEx(None, COINIT_APARTMENTTHREADED).ok().unwrap();
        let root = std::env::temp_dir().join(format!("spale-file-drop-smoke-{}", crate::core::new_uuid()));
        std::fs::create_dir_all(&root).unwrap();
        let mut fixture = Fixture { controller: None, window: None, root };
        let first = fixture.root.join("space name.txt");
        let second = fixture.root.join("unicode-ž文件.txt");
        let folder = fixture.root.join("folder space");
        std::fs::create_dir_all(&folder).unwrap();
        std::fs::write(&first, "first").unwrap();
        std::fs::write(&second, "second").unwrap();
        std::fs::write(fixture.root.join("index.html"),
            r#"<!doctype html><input id="files" type="file" multiple><script>
            chrome.webview.addEventListener('message', event => {
                if (event.data?.type === 'spale:file-paths-result') {
                    chrome.webview.postMessage(JSON.stringify({smokeResult: event.data}));
                }
            });
            document.addEventListener('dragover', event => { event.preventDefault(); event.dataTransfer.dropEffect = 'copy'; });
            document.addEventListener('drop', event => {
                event.preventDefault();
                chrome.webview.postMessageWithAdditionalObjects(
                    JSON.stringify({type:'spale:file-paths',requestId:'smoke-folder',count:event.dataTransfer.files.length}),
                    event.dataTransfer.files);
            });
            </script>"#).unwrap();
        let hwnd = CreateWindowExW(WINDOW_EX_STYLE(0), w!("STATIC"), w!("Spale file-drop smoke"),
            WS_OVERLAPPED, 0, 0, 640, 480, None, None, None, None).unwrap();
        fixture.window = Some(hwnd);

        let (tx, rx) = mpsc::channel();
        let options = ICoreWebView2EnvironmentOptions::from(webview2_com::CoreWebView2EnvironmentOptions::default());
        CreateCoreWebView2EnvironmentWithOptions(PCWSTR::null(),
            &HSTRING::from(fixture.root.join("profile").as_path()), &options,
            &CreateCoreWebView2EnvironmentCompletedHandler::create(Box::new(move |result, environment| {
                let _ = tx.send(result.and_then(|_| environment.ok_or_else(|| windows061::core::Error::from(E_POINTER))));
                Ok(())
            }))).unwrap();
        let environment = pump(&rx, "environment").unwrap();
        let (tx, rx) = mpsc::channel();
        environment.CreateCoreWebView2Controller(hwnd,
            &CreateCoreWebView2ControllerCompletedHandler::create(Box::new(move |result, controller| {
                let _ = tx.send(result.and_then(|_| controller.ok_or_else(|| windows061::core::Error::from(E_POINTER))));
                Ok(())
            }))).unwrap();
        let controller = pump(&rx, "controller").unwrap();
        fixture.controller = Some(controller.clone());
        controller.SetBounds(RECT { left:0, top:0, right:640, bottom:480 }).unwrap();
        let core = controller.CoreWebView2().unwrap();
        core.cast::<ICoreWebView2_3>().unwrap().SetVirtualHostNameToFolderMapping(
            w!("tauri.localhost"), &HSTRING::from(fixture.root.as_path()),
            COREWEBVIEW2_HOST_RESOURCE_ACCESS_KIND_DENY_CORS).unwrap();

        let wry_errors = Rc::new(Cell::new(0));
        let errors = wry_errors.clone();
        let mut wry_token = 0;
        core.add_WebMessageReceived(&WebMessageReceivedEventHandler::create(Box::new(move |_, args| {
            let Some(args) = args else { return Ok(()) };
            let result = read_string(|out| args.TryGetWebMessageAsString(out));
            if result.is_err() { errors.set(errors.get() + 1); }
            result.map(|_| ())
        })), &mut wry_token).unwrap();
        let mut native_token = 0;
        core.add_WebMessageReceived(&WebMessageReceivedEventHandler::create(Box::new(move |core, args| {
            receive("main", core, args)
        })), &mut native_token).unwrap();
        let (tx, rx) = mpsc::channel();
        let mut result_token = 0;
        core.add_WebMessageReceived(&WebMessageReceivedEventHandler::create(Box::new(move |_, args| {
            if let Some(args) = args {
                if let Ok(raw) = read_string(|out| args.TryGetWebMessageAsString(out)) {
                    if let Ok(value) = serde_json::from_str::<serde_json::Value>(&raw) {
                        if value.get("smokeResult").is_some() { let _ = tx.send(value["smokeResult"].clone()); }
                    }
                }
            }
            Ok(())
        })), &mut result_token).unwrap();
        let (nav_tx, nav_rx) = mpsc::channel();
        let mut nav_token = 0;
        core.add_NavigationCompleted(&NavigationCompletedEventHandler::create(Box::new(move |_, args| {
            let mut success = windows061::core::BOOL(0);
            if let Some(args) = args { args.IsSuccess(&mut success)?; }
            let _ = nav_tx.send(success.as_bool());
            Ok(())
        })), &mut nav_token).unwrap();
        core.Navigate(w!("http://tauri.localhost/index.html")).unwrap();
        assert!(pump(&nav_rx, "navigation"));
        let document = devtools(&core, "DOM.getDocument", serde_json::json!({}));
        let input = devtools(&core, "DOM.querySelector", serde_json::json!({
            "nodeId": document["root"]["nodeId"], "selector":"#files"
        }));
        devtools(&core, "DOM.setFileInputFiles", serde_json::json!({
            "nodeId": input["nodeId"], "files": [first.to_string_lossy(), second.to_string_lossy()]
        }));
        evaluate(&core, r#"chrome.webview.postMessageWithAdditionalObjects(
            JSON.stringify({type:'spale:file-paths', requestId:'smoke-real', count:2}),
            document.querySelector('#files').files)"#);
        let response = pump(&rx, "real files response");
        assert_eq!(response["paths"], serde_json::json!([first.to_string_lossy(), second.to_string_lossy()]));
        assert_eq!(response["requestId"], "smoke-real");
        assert!(response.get("error").is_none());

        println!("Two real fixture file paths passed.");
        evaluate(&core, r#"try {
            chrome.webview.postMessageWithAdditionalObjects(
                JSON.stringify({type:'spale:file-paths', requestId:'smoke-synthetic', count:1}),
                [new File(['test'], 'C:/forged-file.txt')]);
        } catch (error) {
            chrome.webview.postMessage(JSON.stringify({smokeResult:{
                requestId:'smoke-synthetic', paths:[], transferRejected:String(error)}}));
        }"#);
        let response = pump(&rx, "synthetic file response");
        if response.get("transferRejected").is_some() {
            assert_eq!(response["paths"], serde_json::json!([]));
            println!("Synthetic File was rejected by WebView2 transfer: {}", response["transferRejected"]);
        } else {
            assert_eq!(response["paths"], serde_json::json!([""]));
        }
        let drag_data = serde_json::json!({"items":[],"files":[folder.to_string_lossy()],"dragOperationsMask":1});
        for kind in ["dragEnter", "dragOver", "drop"] {
            devtools(&core, "Input.dispatchDragEvent", serde_json::json!({"type":kind,"x":30,"y":120,"data":drag_data}));
        }
        let response = pump(&rx, "directory drop response");
        assert_eq!(response["paths"], serde_json::json!([folder.to_string_lossy()]));
        assert_eq!(response["requestId"], "smoke-folder");
        assert_eq!(wry_errors.get(), 0);
        core.remove_WebMessageReceived(result_token).unwrap();
        core.remove_WebMessageReceived(native_token).unwrap();
        core.remove_WebMessageReceived(wry_token).unwrap();
        core.remove_NavigationCompleted(nav_token).unwrap();
        println!("WebView2 roundtrip passed: two real paths (space/Unicode), synthetic File rejected or empty, folder via DOM drop, no Wry handler errors.");
    }
}
