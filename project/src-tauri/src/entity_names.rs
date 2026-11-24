use icu_normalizer::ComposingNormalizerBorrowed;

fn nfc(s: &str) -> String {
    ComposingNormalizerBorrowed::new_nfc().normalize(s).into_owned()
}

fn js_space(c: char) -> bool {
    (c.is_whitespace() && c != '\u{85}') || c == '\u{feff}'
}

pub fn name_key(name: &str) -> String {
    let mut out = String::with_capacity(name.len());
    let mut gap = false;
    for c in nfc(name).chars() {
        if js_space(c) { gap = true; continue; }
        if gap && !out.is_empty() { out.push(' '); }
        gap = false;
        out.push(c);
    }
    nfc(&out.to_lowercase())
}

pub fn clean(name: &str) -> String {
    nfc(name).trim_matches(js_space).to_string()
}

pub fn taken<'a>(existing: &'a [(String, String)], wanted: &str, except: Option<&str>) -> Option<&'a (String, String)> {
    let key = name_key(wanted);
    if key.is_empty() { return None; }
    existing.iter().find(|(id, name)| except != Some(id.as_str()) && name_key(name) == key)
}

pub fn free_name(existing: &[(String, String)], wanted: &str, except: Option<&str>, fallback: &str) -> String {
    let used: std::collections::HashSet<String> = existing.iter()
        .filter(|(id, _)| except != Some(id.as_str()))
        .map(|(_, name)| name_key(name)).collect();
    let wanted = clean(wanted);
    let wanted = if wanted.is_empty() { fallback.to_string() } else { wanted };
    if !used.contains(&name_key(&wanted)) { return wanted; }
    let trimmed = wanted.trim_end_matches(|c: char| c.is_ascii_digit());
    let base = if trimmed.len() < wanted.len() && trimmed.ends_with(js_space) {
        trimmed.trim_end_matches(js_space).to_string()
    } else { wanted.clone() };
    let base = if base.is_empty() { fallback.to_string() } else { base };
    (2..).map(|n| format!("{base} {n}")).find(|c| !used.contains(&name_key(c))).unwrap()
}

pub fn duplicate_message(kind: &str, name: &str) -> String {
    format!("A {kind} named \"{}\" already exists.", clean(name))
}

pub fn owner_key(kind: &str, id: &str) -> String {
    format!("{kind}:{id}")
}

pub fn valid_owner(owner: &str) -> bool {
    let Some((kind, id)) = owner.split_once(':') else { return false };
    matches!(kind, "space" | "swarm" | "board")
        && !id.is_empty() && id.len() <= 160
        && id.bytes().all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'.' | b':' | b'-'))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rows(names: &[(&str, &str)]) -> Vec<(String, String)> {
        names.iter().map(|(a, b)| (a.to_string(), b.to_string())).collect()
    }

    #[test]
    fn names_compare_as_a_person_reads_them() {
        assert_eq!(name_key("  Spale   Studio "), "spale studio");
        assert_eq!(name_key("SPALESTUDIO"), name_key("spalestudio"));
        assert_eq!(name_key("Caf\u{e9}"), name_key("Cafe\u{301}"));
        assert_eq!(name_key("a\u{a0}b\tc\u{feff}"), "a b c");
        assert_eq!(name_key("Ä"), "ä");
        assert_eq!(name_key("   "), "");
    }

    #[test]
    fn a_taken_name_is_found_except_on_its_own_record() {
        let list = rows(&[("a", "spalestudio"), ("b", "Other")]);
        assert_eq!(taken(&list, " SpaleStudio ", None).map(|r| r.0.as_str()), Some("a"));
        assert!(taken(&list, "spalestudio", Some("a")).is_none(), "renaming to its own name is allowed");
        assert!(taken(&list, "", None).is_none());
    }

    #[test]
    fn a_free_name_gets_the_next_number() {
        let list = rows(&[("a", "SpaleSpace"), ("b", "SpaleSpace 2"), ("c", "x")]);
        assert_eq!(free_name(&list, "SpaleSpace", None, "Space"), "SpaleSpace 3");
        assert_eq!(free_name(&list, "spalespace 2", None, "Space"), "spalespace 3", "the asked-for spelling is kept");
        assert_eq!(free_name(&list, "New", None, "Space"), "New");
        assert_eq!(free_name(&list, "  ", None, "x"), "x 2");
        assert_eq!(free_name(&list, "SpaleSpace", Some("a"), "Space"), "SpaleSpace");
    }

    #[test]
    fn owner_keys_name_the_kind() {
        assert_eq!(owner_key("swarm", "abc"), "swarm:abc");
        assert!(valid_owner("space:3f2a-1"));
        assert!(valid_owner("swarm:swarm-5b0e"));
        assert!(!valid_owner("thing:1"));
        assert!(!valid_owner("space:"));
        assert!(!valid_owner("space:a b"));
    }
}
