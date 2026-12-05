use serde_json::Value;

pub(crate) fn valid_id(id: &str) -> bool {
    id.len() == 36
        && id.bytes().enumerate().all(|(i, b)| if [8, 13, 18, 23].contains(&i) { b == b'-' } else { b.is_ascii_hexdigit() })
}

pub fn native_error(details: Value) {
    crate::logline(&format!("[diagnostic] {}", crate::diagnostic_details::sanitize(&details)));
}

pub fn install_panic_hook() {
    let previous = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let place = info.location().map(|at| format!("line {}, column {}", at.line(), at.column())).unwrap_or_default();
        crate::system::note_crash(&format!("[panic] {place}"));
        previous(info);
    }));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_full_identifier_is_accepted() {
        assert!(valid_id("11111111-1111-4111-8111-111111111111"));
        for bad in ["", "arbitrary", "11111111-1111-4111-8111-11111111111g", "C:/private/log.txt"] {
            assert!(!valid_id(bad), "{bad}");
        }
    }
}
