use url::Url;

pub fn app_label(label: &str) -> bool {
    label == "main" || label == "overlay" || label.strip_prefix("float-").is_some_and(|tail|
        !tail.is_empty() && tail.len() <= 64 && tail.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_' || c == b'-'))
}

pub fn app_document(url: &Url, development: bool) -> bool {
    if !url.username().is_empty() || url.password().is_some() { return false; }
    match (url.scheme(), url.host_str(), url.port()) {
        ("tauri", Some("localhost"), None) => true,
        ("http" | "https", Some("tauri.localhost"), None) => true,
        ("http", Some("localhost"), Some(5180)) if development => true,
        _ => false,
    }
}

pub fn trusted_caller(label: &str, url: &Url, development: bool) -> bool {
    app_label(label) && app_document(url, development)
}

pub fn require_app(webview: &tauri::Webview) -> Result<(), String> {
    if !app_label(webview.label()) { return Err("Native commands are restricted to SpaleStudio documents.".into()); }
    let url = webview.url().map_err(|_| "The calling document could not be verified.".to_string())?;
    if !trusted_caller(webview.label(), &url, cfg!(debug_assertions)) {
        return Err("Native commands are restricted to SpaleStudio documents.".into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn app_and_detached_documents_keep_native_access() {
        for label in ["main", "overlay", "float-terminal_1"] {
            for raw in ["tauri://localhost/index.html", "http://tauri.localhost/", "https://tauri.localhost/index.html?floating=true"] {
                assert!(trusted_caller(label, &Url::parse(raw).unwrap(), false), "{label}: {raw}");
            }
        }
    }
    #[test]
    fn browser_and_dialog_labels_never_inherit_their_parent_window() {
        for label in ["browser", "browser-row-123", "dlg-1", "float-", "main-browser", "float-../main"] {
            for raw in ["http://tauri.localhost/", "http://localhost:5180/", "https://example.com/"] {
                assert!(!trusted_caller(label, &Url::parse(raw).unwrap(), true), "{label}: {raw}");
            }
        }
    }
    #[test]
    fn remote_and_lookalike_origins_never_receive_native_access() {
        for raw in ["https://example.com/", "https://tauri.localhost.example.com/", "http://localhost:5181/", "http://127.0.0.1:5180/", "http://evil@localhost:5180/", "file:///C:/test.html", "about:blank", "data:text/html,test"] {
            assert!(!trusted_caller("main", &Url::parse(raw).unwrap(), true), "{raw}");
        }
    }
    #[test]
    fn development_origin_is_not_trusted_in_release() {
        let url = Url::parse("http://localhost:5180/index.html?floating=true").unwrap();
        assert!(trusted_caller("main", &url, true));
        assert!(!trusted_caller("main", &url, false));
    }
}
