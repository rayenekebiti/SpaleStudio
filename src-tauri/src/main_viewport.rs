use tauri::{Manager, Runtime, Window, WindowEvent, Webview};
use tauri::webview::PageLoadEvent;

pub fn sync<R: Runtime>(window: &Window<R>) -> tauri::Result<()> {
    if window.label() != "main" || window.is_minimized()? { return Ok(()); }
    let size = window.inner_size()?;
    if size.width == 0 || size.height == 0 { return Ok(()); }
    if let Some(view) = window.get_webview("main") {
        crate::ui_watch::geometry();
        view.set_position(tauri::PhysicalPosition::new(0, 0))?;
        view.set_size(size)?;
    }
    Ok(())
}

pub fn on_window_event<R: Runtime>(window: &Window<R>, event: &WindowEvent) {
    if matches!(event, WindowEvent::Focused(true) | WindowEvent::Resized(_) | WindowEvent::ScaleFactorChanged { .. }) {
        let _ = sync(window);
    }
}

pub fn on_page_load<R: Runtime>(view: &Webview<R>, event: PageLoadEvent) {
    if event == PageLoadEvent::Finished { let _ = sync(&view.window()); }
}
