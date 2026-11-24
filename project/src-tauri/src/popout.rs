use tauri::webview::{NewWindowFeatures, NewWindowResponse};
use tauri::{AppHandle, Manager, Runtime, Url, WebviewUrl, WebviewWindowBuilder, Wry};

const FRAGMENT: &str = "spale-popout:";
pub const LABEL_PREFIX: &str = "popout-";

fn valid_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 40 && id.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

fn popout_id(url: &Url) -> Option<&str> {
    if url.scheme() != "about" || url.path() != "blank" || url.query().is_some() { return None; }
    let id = url.fragment()?.strip_prefix(FRAGMENT)?;
    valid_id(id).then_some(id)
}

pub fn close<R: Runtime>(app: &AppHandle<R>, id: &str) -> Result<(), String> {
    if !valid_id(id) { return Err("Unknown pop-out window".into()); }
    if let Some(window) = app.get_webview_window(&format!("{LABEL_PREFIX}{id}")) {
        window.destroy().map_err(|e| e.to_string())?;
    }
    Ok(())
}

pub fn close_all<R: Runtime>(app: &AppHandle<R>) {
    for (label, window) in app.webview_windows() {
        if label.starts_with(LABEL_PREFIX) { let _ = window.destroy(); }
    }
}

pub fn handle_new_window(app: &AppHandle<Wry>, url: Url, features: NewWindowFeatures) -> NewWindowResponse<Wry> {
    let Some(id) = popout_id(&url) else { return NewWindowResponse::Deny };
    let label = format!("{LABEL_PREFIX}{id}");
    if app.get_webview_window(&label).is_some() { return NewWindowResponse::Deny; }
    let built = WebviewWindowBuilder::new(app, &label, WebviewUrl::External("about:blank".parse().expect("static url")))
        .window_features(features)
        .title("SpaleSwarm")
        .min_inner_size(420.0, 320.0)
        .disable_drag_drop_handler()
        .on_navigation(|url| url.scheme() == "about" && url.path() == "blank")
        .on_new_window(|_, _| NewWindowResponse::Deny)
        .on_document_title_changed(|window, title| { let _ = window.set_title(&title); })
        .build();
    match built {
        Ok(window) => {
            #[cfg(windows)]
            crate::set_native_window_icon(&window);
            NewWindowResponse::Create { window }
        }
        Err(error) => {
            crate::logline(&format!("[popout] {label} could not open: {error}"));
            NewWindowResponse::Deny
        }
    }
}

pub fn any_visible<R: Runtime>(app: &AppHandle<R>) -> bool {
    app.webview_windows().iter().any(|(label, window)| label.starts_with(LABEL_PREFIX)
        && window.is_visible().unwrap_or(false) && !window.is_minimized().unwrap_or(true))
}

#[cfg(test)]
mod tests {
    use super::*;
    fn id(s: &str) -> Option<String> { popout_id(&Url::parse(s).unwrap()).map(str::to_owned) }
    #[test]
    fn only_the_blank_popout_document_is_accepted() {
        assert_eq!(id("about:blank#spale-popout:swarm").as_deref(), Some("swarm"));
        assert_eq!(id("about:blank#spale-popout:swarm-2").as_deref(), Some("swarm-2"));
        for bad in ["about:blank", "about:blank#swarm", "about:blank#spale-popout:", "about:blank#spale-popout:Swarm",
            "about:blank#spale-popout:a/b", "about:blank?x=1#spale-popout:swarm", "about:srcdoc#spale-popout:swarm",
            "https://example.com/#spale-popout:swarm", "http://localhost:5180/#spale-popout:swarm",
            "about:blank#spale-popout:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"] {
            assert_eq!(id(bad), None, "{bad}");
        }
    }
}
