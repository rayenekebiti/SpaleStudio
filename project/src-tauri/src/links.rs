use windows::core::HSTRING;
use windows::Win32::UI::Shell::ShellExecuteW;
use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

fn allowed(url: &str) -> bool {
    url.starts_with("https://") || url.starts_with("http://")
}

pub fn open_external(url: &str) -> bool {
    if !allowed(url) {
        return false;
    }
    unsafe {
        let _ = ShellExecuteW(None, &HSTRING::from("open"), &HSTRING::from(url), None, None, SW_SHOWNORMAL);
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_url_that_is_not_a_web_page_is_not_opened() {
        for bad in [
            "file:///C:/Windows/System32/calc.exe",
            r"C:\Windows\System32\calc.exe",
            r"\\evil.example\share\payload.exe",
            "javascript:alert(1)",
            "ms-settings:",
            "",
        ] {
            assert!(!open_external(bad), "{bad} must not be opened");
        }
    }
}
