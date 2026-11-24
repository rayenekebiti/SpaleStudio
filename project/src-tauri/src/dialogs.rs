use std::sync::atomic::{AtomicU64, Ordering};

#[allow(dead_code)]
pub struct Palette {
    pub scheme: &'static str,
    pub surface: &'static str,
    pub surface_raised: &'static str,
    pub border: &'static str,
    pub border_strong: &'static str,
    pub hover: &'static str,
    pub text_primary: &'static str,
    pub text_secondary: &'static str,
    pub text_tertiary: &'static str,
    pub accent: &'static str,
    pub accent_top: &'static str,
    pub accent_bottom: &'static str,
    pub on_accent: &'static str,
    pub danger: &'static str,
    pub danger_top: &'static str,
    pub danger_bottom: &'static str,
    pub on_danger: &'static str,
    pub shadow: &'static str,
}

const DARK: Palette = Palette {
    scheme: "dark",
    surface: "#1c1a18",
    surface_raised: "#0d0c0b",
    border: "rgba(255, 253, 249, 0.09)",
    border_strong: "rgba(255, 253, 249, 0.15)",
    hover: "rgba(255, 253, 249, 0.055)",
    text_primary: "#f2efe9",
    text_secondary: "#a8a39a",
    text_tertiary: "#837e76",
    accent: "#d4af56",
    accent_top: "#e3c77c",
    accent_bottom: "#c29a3b",
    on_accent: "#17140d",
    danger: "#9e372e",
    danger_top: "#b2453a",
    danger_bottom: "#8a2f27",
    on_danger: "#ffe9e6",
    shadow: "rgba(0, 0, 0, 0.45)",
};

const LIGHT: Palette = Palette {
    scheme: "light",
    surface: "#ffffff",
    surface_raised: "#ffffff",
    border: "rgba(26, 24, 21, 0.13)",
    border_strong: "rgba(26, 24, 21, 0.22)",
    hover: "rgba(26, 24, 21, 0.05)",
    text_primary: "#1a1815",
    text_secondary: "#55504a",
    text_tertiary: "#736d65",
    accent: "#8a6d1c",
    accent_top: "#a9862a",
    accent_bottom: "#725a17",
    on_accent: "#fffdf9",
    danger: "#b93227",
    danger_top: "#c73d31",
    danger_bottom: "#a32e26",
    on_danger: "#fffdf9",
    shadow: "rgba(26, 24, 21, 0.18)",
};

pub fn palette() -> &'static Palette {
    let settings = crate::core::read_settings(crate::data::current_user_id());
    match settings.get("theme").and_then(|t| t.as_str()) {
        Some("light") | Some("chalk") => &LIGHT,
        Some("dark") | Some("pink") | Some("graphite") | Some("void") | Some("neon-rain") | Some("nocturne")
        | Some("driftwood") | Some("kiln") | Some("glacier") | Some("acid") | Some("velvet")
        | Some("rosewood") => &DARK,
        _ => {
            if windows_prefers_dark() {
                &DARK
            } else {
                &LIGHT
            }
        }
    }
}

const TOKENS_CSS: &str = include_str!("../../src/renderer/styles/tokens.css");
const THEMES_CSS: &str = include_str!("../../src/renderer/styles/themes.css");

const DIALOG_ANSWER: &str = include_str!(concat!(env!("OUT_DIR"), "/dialog_answer.js"));
const DIALOG_CLOSE: &str = include_str!(concat!(env!("OUT_DIR"), "/dialog_close.js"));
const DIALOG_BOOTSTRAP: &str = include_str!(concat!(env!("OUT_DIR"), "/dialog_bootstrap.js"));
#[cfg(test)]
const DIALOG_ANSWER_RAW: &str = include_str!("dialog_answer.js");
#[cfg(test)]
const DIALOG_CLOSE_RAW: &str = include_str!("dialog_close.js");
#[cfg(test)]
const DIALOG_BOOTSTRAP_RAW: &str = include_str!("dialog_bootstrap.js");

fn bind_nonce(html: &str, nonce: &str) -> Option<String> {
    let start = html.rfind("<script>")? + "<script>".len();
    let end = start + html[start..].find("</script>")?;
    let script = &html[start..end];
    if !script.contains("%NONCE%") {
        return None;
    }
    let mut bound = html.to_string();
    bound.replace_range(start..end, &script.replace("%NONCE%", &format!("{nonce}:")));
    Some(bound)
}

fn bootstrap_script(html: &str) -> Option<String> {
    if !DIALOG_BOOTSTRAP.contains("__HTML_PAYLOAD__") {
        return None;
    }
    Some(DIALOG_BOOTSTRAP.replace(
        "__HTML_PAYLOAD__",
        &serde_json::to_string(html).unwrap_or_else(|_| "''".into()),
    ))
}

pub fn theme_id() -> String {
    const IDS: [&str; 14] = [
        "dark", "light", "pink", "graphite", "void", "neon-rain", "nocturne", "driftwood", "kiln",
        "glacier", "acid", "velvet", "rosewood", "chalk",
    ];
    let settings = crate::core::read_settings(crate::data::current_user_id());
    match settings.get("theme").and_then(|t| t.as_str()) {
        Some(id) if IDS.contains(&id) => id.to_string(),
        Some("system") => "graphite".to_string(),
        _ => if windows_prefers_dark() { "dark".to_string() } else { "light".to_string() },
    }
}

#[cfg(windows)]
fn windows_prefers_dark() -> bool {
    use windows::core::HSTRING;
    use windows::Win32::Foundation::ERROR_SUCCESS;
    use windows::Win32::System::Registry::{
        RegCloseKey, RegOpenKeyExW, RegQueryValueExW, HKEY, HKEY_CURRENT_USER, KEY_READ,
        REG_VALUE_TYPE,
    };
    let mut key = HKEY::default();
    let path = HSTRING::from(r"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize");
    let opened = unsafe { RegOpenKeyExW(HKEY_CURRENT_USER, &path, None, KEY_READ, &mut key) };
    if opened != ERROR_SUCCESS {
        return true;
    }
    let name = HSTRING::from("AppsUseLightTheme");
    let mut kind = REG_VALUE_TYPE::default();
    let mut buf = [0u8; 4];
    let mut size = 4u32;
    let read = unsafe {
        RegQueryValueExW(key, &name, None, Some(&mut kind), Some(buf.as_mut_ptr()), Some(&mut size))
    };
    unsafe { let _ = RegCloseKey(key); }
    if read != ERROR_SUCCESS {
        return true;
    }
    u32::from_le_bytes(buf) == 0
}

#[cfg(not(windows))]
fn windows_prefers_dark() -> bool {
    true
}

pub fn escape_html(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for c in value.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            c => out.push(c),
        }
    }
    out
}

pub fn css(_p: &Palette) -> String {
    "*{margin:0;padding:0;box-sizing:border-box}\
     body{font-family:'Segoe UI Variable Text','SF Pro Text','Inter',system-ui,-apple-system,'Segoe UI',sans-serif;\
     background:var(--bg-secondary);color:var(--text-primary);padding:18px 20px 16px;\
     display:flex;flex-direction:column;gap:10px;min-height:100vh;\
     border:1px solid var(--border-secondary);font-size:13px;-webkit-font-smoothing:antialiased;\
     user-select:none;cursor:default}\
     h3{font-size:14px;font-weight:600;letter-spacing:-0.01em;color:var(--text-primary)}\
     p{font-size:12.5px;line-height:1.55;color:var(--text-secondary)}\
     p strong,b{color:var(--text-primary);font-weight:600}\
     .btns{display:flex;gap:8px;justify-content:flex-end;margin-top:auto;padding-top:6px}\
     button{font:inherit;font-size:12.5px;font-weight:500;padding:7px 15px;border-radius:9px;\
     cursor:pointer;border:1px solid transparent;\
     transition:background-color .13s ease,border-color .13s ease,transform .13s ease}\
     button:focus-visible{outline:2px solid var(--accent);outline-offset:2px}\
     button:active{transform:translateY(0.5px)}\
     .ghost{background:transparent;border-color:var(--border-strong);color:var(--text-primary)}\
     .ghost:hover{background:var(--bg-hover)}\
     .accent{background:var(--accent);color:var(--text-on-accent);font-weight:600}\
     .accent:hover{filter:brightness(1.06)}\
     .danger{background:var(--danger);border-color:var(--danger);color:#fff;font-weight:600}\
     .danger:hover{filter:brightness(1.08)}\
     input{width:100%;padding:9px 12px;font:inherit;font-size:13px;\
     border:1px solid var(--border-strong);border-radius:9px;background:var(--bg-primary);\
     color:var(--text-primary);outline:none;user-select:text;cursor:text}\
     input:focus{border-color:var(--accent);box-shadow:0 0 0 3px rgba(var(--accent-rgb),.18)}\
     .path{font-family:'Cascadia Code','JetBrains Mono','SF Mono',Consolas,monospace;\
     font-size:12px;line-height:1.5;padding:10px 12px;border-radius:8px;\
     background:var(--bg-primary);border:1px solid var(--border-secondary);border-left:2px solid var(--accent);\
     color:var(--text-primary);word-break:break-all;user-select:text;cursor:text}\
     .decide{display:flex;align-items:center;justify-content:space-between;gap:12px;\
     margin-top:auto;padding-top:13px;border-top:1px solid var(--border-secondary)}\
     .no{background:none;border:none;border-radius:6px;padding:7px 10px;color:var(--text-tertiary);\
     font-size:12.5px;font-weight:500}\
     .no:hover{background:none;color:var(--text-primary)}\
     .no:focus-visible{outline:none;background:var(--bg-hover);color:var(--text-primary);\
     box-shadow:inset 0 0 0 1px var(--border-strong)}\
     .yes{background:var(--accent);border:none;box-shadow:none;color:var(--text-on-accent);font-weight:600;\
     padding:9px 16px;border-radius:8px}\
     .yes:hover{filter:brightness(1.06)}".to_string()
}

pub fn document(p: &Palette, body: &str) -> String {
    format!(
        "<!DOCTYPE html><html data-theme=\"{theme}\"><head>\
         <meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'\">\
         <style>{tokens}\n{themes}\n{own}</style></head><body>{body}</body></html>",
        theme = theme_id(),
        tokens = TOKENS_CSS,
        themes = THEMES_CSS,
        own = css(p),
        body = body
    )
}


static NEXT_LABEL: AtomicU64 = AtomicU64::new(1);

pub fn show(
    app: &tauri::AppHandle,
    html: String,
    width: f64,
    height: f64,
    default: String,
    done: impl Fn(String) + Send + Sync + 'static,
) {
    let _ = show_labeled(app, html, width, height, default, done);
}

pub fn show_labeled(
    app: &tauri::AppHandle,
    html: String,
    width: f64,
    height: f64,
    default: String,
    done: impl Fn(String) + Send + Sync + 'static,
) -> String {
    let done = std::sync::Arc::new(done);
    use tauri::{Listener, Manager, WebviewUrl, WebviewWindowBuilder};
    let label = format!("dlg{}", NEXT_LABEL.fetch_add(1, Ordering::Relaxed));
    let label_out = label.clone();

    let nonce = {
        let mut b = [0u8; 16];
        if getrandom::fill(&mut b).is_err() {
            crate::logline("[dialog] refused: could not create a secure nonce");
            done(default);
            return label_out;
        }
        b.iter().map(|x| format!("{x:02x}")).collect::<String>()
    };
    let Some(html) = bind_nonce(&html, &nonce) else {
        crate::logline("[dialog] refused: body is missing the %NONCE% placeholder; its answer could not be nonce-scoped");
        done(default);
        return label_out;
    };

    let app = app.clone();
    std::thread::spawn(move || {
        let app = &app;

    let p = palette();

    let Some(script) = bootstrap_script(&html) else {
        crate::logline("[dialog] refused: bootstrap helper is missing the __HTML_PAYLOAD__ placeholder");
        done(default);
        return;
    };

    let built = WebviewWindowBuilder::new(app, &label, WebviewUrl::App("dialog.html".into()))
        .title("")
        .decorations(false)
        .resizable(false)
        .minimizable(false)
        .maximizable(false)
        .always_on_top(true)
        .center()
        .inner_size(width, height)
        .background_color(hex_to_color(p.surface))
        .on_navigation(|url| dialog_document(url, cfg!(debug_assertions)))
        .on_new_window(|_, _| tauri::webview::NewWindowResponse::Deny)
        .initialization_script(&script)
        .build();

    let Ok(win) = built else {
        done(default);
        return;
    };

    let fallback = default.clone();
    let settled = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
    let finish = {
        let settled = settled.clone();
        let app = app.clone();
        let label = label.clone();
        std::sync::Arc::new(move |value: String| {
            if settled.swap(true, Ordering::SeqCst) {
                return;
            }
            if let Some(w) = app.get_webview_window(&label) {
                let _ = w.close();
            }
            done(value);
        })
    };

    {
        let finish = finish.clone();
        let default = default.clone();
        win.on_window_event(move |e| {
            if matches!(
                e,
                tauri::WindowEvent::Destroyed | tauri::WindowEvent::CloseRequested { .. }
            ) {
                finish(default.clone());
            }
        });
    }
    {
        let finish = finish.clone();
        let want = format!("{nonce}:");
        win.listen("spale:dialog", move |event| {
            let raw = serde_json::from_str::<String>(event.payload())
                .unwrap_or_else(|_| event.payload().trim_matches('"').to_string());
            let Some(answer) = raw.strip_prefix(&want) else { return };
            finish(answer.to_string());
        });
    }
    {
        let app = app.clone();
        let label = label.clone();
        let finish = finish.clone();
        let settled = settled.clone();
        std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(400));
            loop {
                if settled.load(Ordering::SeqCst) {
                    return;
                }
                if app.get_webview_window(&label).is_none() {
                    finish(fallback.clone());
                    return;
                }
                std::thread::sleep(std::time::Duration::from_millis(250));
            }
        });
    }

    let _ = win.set_focus();
    });
    label_out
}

fn hex_to_color(hex: &str) -> tauri::window::Color {
    let h = hex.trim_start_matches('#');
    let n = u32::from_str_radix(h, 16).unwrap_or(0x1c1a18);
    tauri::window::Color(
        ((n >> 16) & 0xff) as u8,
        ((n >> 8) & 0xff) as u8,
        (n & 0xff) as u8,
        255,
    )
}

pub fn answer_script(default_on_escape: &str) -> String {
    debug_assert!(
        !default_on_escape.contains(['\'', '\\', '\n', '\r']),
        "dialog escape answer must be a simple literal",
    );
    format!("<script>{}</script>", DIALOG_ANSWER.replace("%ESCAPE%", default_on_escape))
}

pub fn confirm_body(p: &Palette, title: &str, message: &str, confirm_label: &str) -> String {
    confirm_body_labels(p, title, message, confirm_label, &crate::i18n::text("Cancel"))
}

pub fn confirm_body_labels(
    p: &Palette,
    title: &str,
    message: &str,
    confirm_label: &str,
    cancel_label: &str,
) -> String {
    let danger = {
        let hay = format!("{confirm_label} {title}").to_lowercase();
        ["delete", "remove", "discard", "obri", "brisan"]
            .iter()
            .any(|w| hay.contains(w))
            || crate::i18n::warns_of_loss(&hay)
    };
    let _ = p;
    format!(
        "<h3>{}</h3><p>{}</p><div class=\"btns\">\
         <button class=\"ghost\" id=\"btnCancel\">{}</button>\
         <button class=\"{}\" id=\"btnOk\">{}</button></div>{}",
        escape_html(title),
        escape_html(message),
        escape_html(&if cancel_label.is_empty() { crate::i18n::text("Cancel") } else { cancel_label.to_string() }),
        if danger { "danger" } else { "accent" },
        escape_html(&if confirm_label.is_empty() { crate::i18n::text("OK") } else { confirm_label.to_string() }),
        answer_script("cancel"),
    )
}

pub fn input_body(title: &str, message: &str, default_value: &str) -> String {
    format!(
        "<h3>{}</h3><p>{}</p>\
         <input id=\"inp\" value=\"{}\" spellcheck=\"false\" autocomplete=\"off\" />\
         <div class=\"btns\">\
         <button class=\"ghost\" id=\"btnCancel\">{}</button>\
         <button class=\"accent\" id=\"btnOk\">{}</button></div>{}",
        escape_html(title),
        escape_html(message),
        escape_html(default_value),
        escape_html(&crate::i18n::text("Cancel")),
        escape_html(&crate::i18n::text("OK")),
        answer_script("cancel"),
    )
}

pub fn trust_body(path: &str, level: &str) -> String {
    let runs = level != "read-only";
    format!(
        "<h3>{}</h3><div class=\"path\">{}</div><p>{}</p>\
         <p>{}</p>\
         <div class=\"decide\">\
         <button class=\"no\" id=\"btnCancel\">{}</button>\
         <button class=\"yes\" id=\"btnOk\">{}</button></div>{}",
        if runs {
            crate::i18n::text("Let SpaleStudio work in this folder?")
        } else {
            crate::i18n::text("Open this folder read-only?")
        },
        escape_html(path),
        if runs {
            crate::i18n::text("Terminals, agents, tasks and build scripts will be able to <b>read, change and run</b> what is in here, as you.")
        } else {
            crate::i18n::text("Files here can be <b>read and edited</b>. Nothing in this folder will be allowed to run.")
        },
        crate::i18n::text("Only say yes to a folder you opened yourself and whose contents you know."),
        crate::i18n::text("Cancel"),
        if runs { crate::i18n::text("Allow this folder") } else { crate::i18n::text("Open read-only") },
        answer_script("cancel"),
    )
}

pub fn admin_consent_body(agent: &str, computer: &str) -> String {
    format!(
        "<h3>{heading}</h3>\
         <p>{wants}</p>\
         <p>{warning}</p>\
         <label style=\"display:flex;gap:8px;align-items:center;margin:10px 0 2px;font-size:12.5px;cursor:pointer\">\
         <input type=\"checkbox\" id=\"rem\" style=\"margin:0\"> {remember}</label>\
         <input type=\"hidden\" id=\"inp\" value=\"allow\">\
         <div class=\"decide\">\
         <button class=\"no\" id=\"btnCancel\">{deny}</button>\
         <button class=\"yes\" id=\"btnOk\">{allow}</button></div>{answer}\
         <script>(()=>{{const set=(c)=>{{document.getElementById('inp').value=c+(document.getElementById('rem').checked?':remember':'');}};\
         const go=()=>{{const o=document.getElementById('btnOk'),c=document.getElementById('btnCancel'),r=document.getElementById('rem');\
         set('allow');r.onchange=()=>set('allow');c.onclick=()=>{{set('deny');o.click();}};c.focus();}};\
         if(document.readyState==='loading'){{window.addEventListener('load',()=>setTimeout(go,0));}}else{{setTimeout(go,0);}}}})();</script>",
        answer = answer_script("cancel"),
        heading = crate::i18n::text("Administrator rights?"),
        wants = crate::i18n::fill("<b>{0}</b> wants an <b>administrator terminal</b> on <b>{1}</b>.", &[&escape_html(agent), &escape_html(computer)]),
        warning = crate::i18n::text("Whatever runs in it can change anything on that computer, as an administrator, without Windows asking there."),
        remember = crate::i18n::fill("Remember this choice for {0} on {1}", &[&escape_html(agent), &escape_html(computer)]),
        deny = crate::i18n::text("Deny"),
        allow = crate::i18n::text("Allow"),
    )
}

pub fn close_body(is_temporary: bool) -> String {
    format!(
        "<h3>{}</h3>\
         <p>{}</p><p>{}</p>\
         <div class=\"btns\">\
         <button class=\"ghost\" id=\"btnCancel\">{}</button>\
         <button class=\"ghost\" id=\"btnNo\">{}</button>\
         <button class=\"accent\" id=\"btnOk\">{}</button></div>\
         <script>{}</script>",
        crate::i18n::text("Unsaved Project"),
        crate::i18n::text("Do you want to save this project before exiting?"),
        if is_temporary {
            crate::i18n::text("This project has not been saved. All session data will be lost.")
        } else {
            crate::i18n::text("You have unsaved changes that will be lost.")
        },
        crate::i18n::text("Cancel"),
        crate::i18n::text("Don&#39;t Save"),
        crate::i18n::text("Save"),
        DIALOG_CLOSE
    )
}

pub(crate) fn dialog_document(url: &url::Url, development: bool) -> bool {
    crate::ipc_security::app_document(url, development)
        && url.path() == "/dialog.html"
        && url.query().is_none()
        && url.fragment().is_none()
}

#[cfg(test)]
mod tests {
    use super::dialog_document;
    use url::Url;

    #[test]
    fn the_dialog_shell_loads_in_release_and_dev() {
        for raw in ["http://tauri.localhost/dialog.html", "https://tauri.localhost/dialog.html", "tauri://localhost/dialog.html"] {
            assert!(dialog_document(&Url::parse(raw).unwrap(), false), "{raw}");
        }
        assert!(dialog_document(&Url::parse("http://localhost:5180/dialog.html").unwrap(), true));
    }

    #[test]
    fn a_dialog_cannot_become_any_other_page() {
        for raw in [
            "http://tauri.localhost/index.html", "http://tauri.localhost/", "http://tauri.localhost/cached-feedback.html",
            "http://tauri.localhost/dialog.html?x=1", "http://tauri.localhost/dialog.html#a", "http://tauri.localhost/sub/dialog.html",
            "https://example.com/dialog.html", "https://tauri.localhost.example.com/dialog.html", "http://evil@tauri.localhost/dialog.html",
            "http://127.0.0.1:5180/dialog.html", "about:blank", "data:text/html,x", "file:///C:/dialog.html",
        ] {
            assert!(!dialog_document(&Url::parse(raw).unwrap(), true), "{raw}");
        }
        assert!(!dialog_document(&Url::parse("http://localhost:5180/dialog.html").unwrap(), false));
    }

    use super::{answer_script, bind_nonce, bootstrap_script, close_body, input_body, trust_body};
    use super::{DIALOG_ANSWER_RAW, DIALOG_BOOTSTRAP_RAW, DIALOG_CLOSE_RAW};

    #[test]
    fn answer_script_fills_escape_and_leaves_the_nonce_placeholder() {
        let s = answer_script("cancel");
        assert!(s.starts_with("<script>") && s.ends_with("</script>"), "wrapped in a script tag");
        assert!(!s.contains("%ESCAPE%"), "the escape answer is substituted at body-build time");
        assert!(s.contains("%NONCE%"), "the nonce placeholder survives to show_labeled");
    }

    #[test]
    fn every_emitting_body_carries_the_nonce_placeholder() {
        assert!(answer_script("cancel").contains("%NONCE%"));
        assert!(input_body("T", "M", "V").contains("%NONCE%"));
        assert!(trust_body("C:/x", "read-only").contains("%NONCE%"));
        assert!(close_body(true).contains("%NONCE%"));
        assert!(close_body(false).contains("%NONCE%"));
    }

    #[test]
    fn the_nonce_binds_at_the_placeholder_and_leaves_none_behind() {
        let body = input_body("Title", "Message", "value");
        assert!(body.contains("%NONCE%"));
        let injected = bind_nonce(&body, "abc123def456").unwrap();
        assert!(!injected.contains("%NONCE%"), "every placeholder is consumed");
        assert!(injected.contains("abc123def456:"), "the nonce prefix is present");
    }

    #[test]
    fn close_body_text_and_buttons_are_unchanged() {
        let temp = close_body(true);
        assert!(temp.contains("btnCancel") && temp.contains("btnNo") && temp.contains("btnOk"));
        assert!(temp.contains("All session data will be lost"));
        assert!(close_body(false).contains("You have unsaved changes that will be lost"));
    }

    #[test]
    fn raw_helper_sources_keep_the_observed_contract() {
        for needle in ["'spale:dialog'", "'%NONCE%'", "'%ESCAPE%'", "pagehide", "'Escape'", "'Enter'", "btnOk", "btnCancel", "inp", "ok:"] {
            assert!(DIALOG_ANSWER_RAW.contains(needle), "dialog_answer.js lost {needle}");
        }
        for needle in ["'spale:dialog'", "'%NONCE%'", "btnNo", "answer('0')", "answer('1')", "answer('2')"] {
            assert!(DIALOG_CLOSE_RAW.contains(needle), "dialog_close.js lost {needle}");
        }
        assert!(DIALOG_BOOTSTRAP_RAW.contains("__HTML_PAYLOAD__") && DIALOG_BOOTSTRAP_RAW.contains("document.write"));
    }

    #[test]
    fn bind_nonce_binds_or_fails_closed() {
        let bound = bind_nonce(&input_body("T", "M", "V"), "abc123def456").expect("real bodies bind");
        assert!(bound.contains("abc123def456:") && !bound.contains("%NONCE%"));
        assert!(bind_nonce("<h3>no script here</h3>", "abc123def456").is_none());
        assert!(bind_nonce("<h3>%NONCE%</h3><script>noNonce()</script>", "abc123def456").is_none());
        let with_user_text = input_body("%NONCE%", "Keep %NONCE% here", "literal %NONCE% input");
        let bound = bind_nonce(&with_user_text, "abc123def456").unwrap();
        assert!(bound.contains("<h3>%NONCE%</h3>") && bound.contains("Keep %NONCE% here"));
        assert!(bound.contains("literal %NONCE% input") && bound.contains("abc123def456:"));
    }

    #[test]
    fn bootstrap_script_fills_payload_and_keeps_json_transport() {
        for html in ["<h3>Ünï 🚀</h3>", "quote ' and \" and \\ end", "break </script> out"] {
            let s = bootstrap_script(html).expect("bootstrap carries __HTML_PAYLOAD__");
            assert!(!s.contains("__HTML_PAYLOAD__"), "placeholder consumed");
            assert!(s.contains(&serde_json::to_string(html).unwrap()), "exact JSON document literal");
        }
    }
}

