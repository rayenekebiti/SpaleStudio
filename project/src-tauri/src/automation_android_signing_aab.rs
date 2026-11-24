use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeSet,
    fs::File,
    io::Read,
    time::{Duration, Instant},
};
type Result<T> = std::result::Result<T, String>;
const MAX_FILE: u64 = 512 * 1024 * 1024;
const MAX_EXPANDED: u64 = 1024 * 1024 * 1024;
const ANDROID: &str = "http://schemas.android.com/apk/res/android";
const DEBUGGABLE: u64 = 0x0101000f;

#[derive(Clone, Copy)]
enum Wire<'a> {
    Number(u64),
    Bytes(&'a [u8]),
    Fixed,
}
struct Field<'a> {
    number: u32,
    value: Wire<'a>,
}
fn varint(bytes: &[u8], at: &mut usize) -> Result<u64> {
    let mut value = 0u64;
    for shift in (0..70).step_by(7) {
        let b = *bytes.get(*at).ok_or("Truncated manifest protobuf varint")?;
        *at += 1;
        if shift == 63 && b > 1 {
            return Err("Manifest protobuf varint overflow".into());
        }
        value |= u64::from(b & 127) << shift;
        if b & 128 == 0 {
            if shift != 0 && b == 0 {
                return Err("Noncanonical manifest protobuf varint".into());
            }
            return Ok(value);
        }
    }
    Err("Manifest protobuf varint overflow".into())
}
fn fields<'a>(bytes: &'a [u8], budget: &mut usize) -> Result<Vec<Field<'a>>> {
    let mut at = 0;
    let mut rows = Vec::new();
    while at < bytes.len() {
        *budget = budget
            .checked_sub(1)
            .ok_or("Manifest exceeds its protobuf field budget")?;
        let tag = varint(bytes, &mut at)?;
        let number = tag >> 3;
        if number == 0 || number > 0x1fff_ffff {
            return Err("Invalid manifest protobuf field number".into());
        }
        let value = match tag & 7 {
            0 => Wire::Number(varint(bytes, &mut at)?),
            1 | 5 => {
                at = at
                    .checked_add(if tag & 7 == 1 { 8 } else { 4 })
                    .ok_or("Manifest offset overflow")?;
                if at > bytes.len() {
                    return Err("Truncated manifest fixed field".into());
                }
                Wire::Fixed
            }
            2 => {
                let length = usize::try_from(varint(bytes, &mut at)?)
                    .map_err(|_| "Manifest length overflow")?;
                let end = at
                    .checked_add(length)
                    .filter(|end| *end <= bytes.len())
                    .ok_or("Truncated manifest protobuf field")?;
                let value = Wire::Bytes(&bytes[at..end]);
                at = end;
                value
            }
            _ => return Err("Unsupported manifest protobuf group or wire type".into()),
        };
        rows.push(Field {
            number: number as u32,
            value,
        });
    }
    Ok(rows)
}
fn one<'a>(rows: &[Field<'a>], number: u32) -> Result<Option<Wire<'a>>> {
    let mut matching = rows.iter().filter(|r| r.number == number);
    let value = matching.next().map(|r| r.value);
    if matching.next().is_some() {
        return Err("Duplicate singular manifest protobuf field".into());
    }
    Ok(value)
}
fn bytes_field<'a>(rows: &[Field<'a>], number: u32) -> Result<Option<&'a [u8]>> {
    match one(rows, number)? {
        None => Ok(None),
        Some(Wire::Bytes(b)) => Ok(Some(b)),
        _ => Err("Manifest field has an unexpected wire type".into()),
    }
}
fn string_field<'a>(rows: &[Field<'a>], number: u32) -> Result<Option<&'a str>> {
    bytes_field(rows, number)?
        .map(|b| {
            let text = std::str::from_utf8(b).map_err(|_| "Manifest string is not UTF-8")?;
            if b.len() > 4096
                || text
                    .chars()
                    .any(|c| c.is_control() && !matches!(c, '\n' | '\r' | '\t'))
            {
                return Err("Manifest string exceeds its supported bound".into());
            }
            Ok(text)
        })
        .transpose()
}
fn number_field(rows: &[Field<'_>], number: u32) -> Result<Option<u64>> {
    match one(rows, number)? {
        None => Ok(None),
        Some(Wire::Number(n)) => Ok(Some(n)),
        _ => Err("Manifest number has an unexpected wire type".into()),
    }
}
fn compiled_string<'a>(bytes: &'a [u8], budget: &mut usize) -> Result<&'a str> {
    let item = fields(bytes, budget)?;
    if item.len() != 1 || !matches!(item[0].number, 2 | 3) {
        return Err("Package compiled value must be a literal string".into());
    }
    let text = fields(
        bytes_field(&item, item[0].number)?.ok_or("Missing compiled package string")?,
        budget,
    )?;
    if text.len() != 1 {
        return Err("Ambiguous compiled package string".into());
    }
    string_field(&text, 1)?.ok_or("Missing compiled package string".into())
}
fn compiled_boolean(bytes: &[u8], budget: &mut usize) -> Result<bool> {
    let item = fields(bytes, budget)?;
    if item.len() != 1 || item[0].number != 7 {
        return Err("Debuggable must be a literal compiled boolean".into());
    }
    let primitive = fields(
        bytes_field(&item, 7)?.ok_or("Missing compiled boolean")?,
        budget,
    )?;
    if primitive.len() != 1 || primitive[0].number != 8 {
        return Err("Debuggable must be a literal compiled boolean".into());
    }
    match number_field(&primitive, 8)? {
        Some(0) => Ok(false),
        Some(1) => Ok(true),
        _ => Err("Invalid compiled debuggable boolean".into()),
    }
}
fn manifest(bytes: &[u8]) -> Result<String> {
    if bytes.is_empty() || bytes.len() > 4 * 1024 * 1024 {
        return Err("AAB manifest must be bounded protobuf XML".into());
    }
    let mut budget = 50000usize;
    let mut nodes = vec![(bytes, 0usize)];
    let mut count = 0;
    let mut package = None;
    let mut applications = 0;
    while let Some((node, depth)) = nodes.pop() {
        count += 1;
        if depth > 128 || count > 20000 {
            return Err("AAB XML exceeds its node/depth bound".into());
        }
        let node = fields(node, &mut budget)?;
        let element = bytes_field(&node, 1)?;
        let text = string_field(&node, 2)?;
        if element.is_some() == text.is_some() {
            return Err("AAB XML node must have exactly one element or text value".into());
        }
        let Some(element) = element else {
            if depth == 0 || text.is_some_and(|s| !s.trim().is_empty()) {
                return Err("AAB manifest contains unsupported text".into());
            }
            continue;
        };
        let element = fields(element, &mut budget)?;
        let name = string_field(&element, 3)?.ok_or("AAB XML element name missing")?;
        let ns = string_field(&element, 2)?.unwrap_or("");
        if name.is_empty() || name.chars().any(char::is_control) {
            return Err("Invalid AAB XML element name".into());
        }
        if depth == 0 && (name != "manifest" || !ns.is_empty()) || depth > 0 && name == "manifest" {
            return Err("AAB requires one unnamespaced manifest root".into());
        }
        if name == "application" {
            applications += 1;
            if depth != 1 || !ns.is_empty() || applications > 1 {
                return Err("AAB application element is ambiguous".into());
            }
        }
        let mut attrs = BTreeSet::new();
        for attr in element.iter().filter(|r| r.number == 4) {
            let Wire::Bytes(attr) = attr.value else {
                return Err("AAB XML attribute wire type is invalid".into());
            };
            let attr = fields(attr, &mut budget)?;
            let name_attr = string_field(&attr, 2)?.ok_or("AAB XML attribute name missing")?;
            let namespace = string_field(&attr, 1)?.unwrap_or("");
            if !attrs.insert((namespace, name_attr)) || attrs.len() > 512 {
                return Err("AAB XML has duplicate or excessive attributes".into());
            }
            let raw = string_field(&attr, 3)?;
            let compiled = bytes_field(&attr, 6)?;
            let id = number_field(&attr, 5)?.unwrap_or(0);
            if id > u32::MAX as u64 {
                return Err("AAB attribute resource ID exceeds its range".into());
            }
            if depth == 0 && name_attr == "package" {
                let value = raw.ok_or("AAB package must be a literal string")?;
                if !namespace.is_empty()
                    || id != 0
                    || package.is_some()
                    || compiled
                        .map(|b| compiled_string(b, &mut budget))
                        .transpose()?
                        .is_some_and(|s| s != value)
                {
                    return Err("AAB package attribute is ambiguous".into());
                }
                package = Some(value.to_owned());
            }
            if name_attr == "debuggable" || id == DEBUGGABLE {
                if name != "application"
                    || namespace != ANDROID
                    || name_attr != "debuggable"
                    || id != 0 && id != DEBUGGABLE
                {
                    return Err("AAB debuggable attribute identity is ambiguous".into());
                }
                let raw = raw
                    .filter(|s| !s.is_empty())
                    .map(|s| match s {
                        "false" => Ok(false),
                        "true" => Ok(true),
                        _ => Err("Debuggable must be a literal boolean"),
                    })
                    .transpose()?;
                let typed = compiled
                    .map(|b| compiled_boolean(b, &mut budget))
                    .transpose()?;
                if raw.is_none() && typed.is_none() || raw.zip(typed).is_some_and(|(a, b)| a != b) {
                    return Err("AAB debuggable representations disagree or are unresolved".into());
                }
                if raw.or(typed) != Some(false) {
                    return Err("Debuggable AAB artifacts cannot use release signing".into());
                }
            }
        }
        for child in element.iter().rev().filter(|r| r.number == 5) {
            let Wire::Bytes(child) = child.value else {
                return Err("AAB XML child wire type is invalid".into());
            };
            nodes.push((child, depth + 1));
        }
    }
    let package = package.ok_or("AAB manifest has no package")?;
    if applications != 1
        || package.len() > 255
        || !package.contains('.')
        || package.split('.').any(|part| {
            part.is_empty()
                || !part
                    .bytes()
                    .next()
                    .is_some_and(|b| b.is_ascii_alphabetic() || b == b'_')
                || !part.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
        })
    {
        return Err("AAB package/application namespace is invalid".into());
    }
    Ok(package)
}
fn signature(name: &str) -> Result<bool> {
    let upper = name.to_ascii_uppercase();
    let Some(part) = upper.strip_prefix("META-INF/") else {
        return Ok(false);
    };
    if !name.starts_with("META-INF/") {
        return Err("AAB META-INF case aliases are unsupported".into());
    }
    if part.contains('/') {
        return Ok(false);
    }
    if part.starts_with("SIG-") {
        return Err("Custom JAR signature metadata is unsupported".into());
    }
    let matched = part == "MANIFEST.MF"
        || [".SF", ".RSA", ".DSA", ".EC"]
            .iter()
            .any(|suffix| part.ends_with(suffix));
    if !matched {
        return Ok(false);
    }
    if name != upper {
        return Err("AAB signature metadata must use its canonical case".into());
    }
    if part != "MANIFEST.MF" {
        let base = part.rsplit_once('.').unwrap().0;
        if base.is_empty()
            || base.len() > 8
            || !base
                .bytes()
                .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit() || b"_-".contains(&b))
        {
            return Err("AAB signature metadata has an unsupported signer name".into());
        }
    }
    Ok(true)
}
pub(super) fn inspect(file: &mut File) -> Result<Value> {
    let expected = super::apk::zip_bound(file, MAX_FILE)?;
    let start = Instant::now();
    let mut zip = zip::ZipArchive::with_config(
        zip::read::Config {
            archive_offset: zip::read::ArchiveOffset::Known(0),
        },
        file,
    )
    .map_err(|_| "AAB ZIP cannot be parsed")?;
    if zip.len() != expected {
        return Err("AAB ZIP parser hid duplicate entries".into());
    }
    let mut names = BTreeSet::new();
    let mut files = BTreeSet::new();
    let mut entries = Vec::new();
    let mut total = 0u64;
    let mut payload_bytes = 0u64;
    let mut package = None;
    let mut config = false;
    for index in 0..zip.len() {
        let mut entry = zip
            .by_index(index)
            .map_err(|_| "AAB ZIP member is encrypted or corrupt")?;
        let name = entry.name().to_owned();
        if name.as_bytes() != entry.name_raw()
            || name.chars().any(char::is_control)
            || name.contains(':')
            || name
                .trim_end_matches('/')
                .split('/')
                .any(|p| p.ends_with(['.', ' ']))
            || !names.insert(name.trim_end_matches('/').to_lowercase())
        {
            return Err("AAB ZIP has duplicate, case-aliased or noncanonical paths".into());
        }
        if entry.is_symlink()
            || entry
                .unix_mode()
                .is_some_and(|mode| !matches!(mode & 0o170000, 0 | 0o100000 | 0o040000))
            || entry.size() > MAX_FILE
        {
            return Err("AAB ZIP has linked, special or oversized entries".into());
        }
        total = total
            .checked_add(entry.size())
            .ok_or("AAB expanded size overflow")?;
        if total > MAX_EXPANDED {
            return Err("AAB expanded archive including signatures exceeds 1 GiB".into());
        }
        let is_signature = signature(&name)?;
        if entry.is_dir() {
            if entry.size() != 0 || is_signature {
                return Err("AAB directory has payload or signature-file identity".into());
            }
            continue;
        }
        files.insert(name.to_lowercase());
        let is_manifest = name == "base/manifest/AndroidManifest.xml";
        let is_config = name == "BundleConfig.pb";
        if (is_manifest || is_config) && entry.size() > 4 * 1024 * 1024 {
            return Err("AAB manifest/config exceeds 4 MiB".into());
        }
        let mut sha = Sha256::new();
        let mut bytes = Vec::new();
        let mut buffer = [0u8; 65536];
        let mut read = 0u64;
        loop {
            if start.elapsed() > Duration::from_secs(180) {
                return Err("AAB inspection exceeded its phase bound".into());
            }
            let n = entry
                .read(&mut buffer)
                .map_err(|_| "AAB member CRC/decompression failed")?;
            if n == 0 {
                break;
            }
            read += n as u64;
            if read > entry.size() {
                return Err("AAB member expanded beyond its declared size".into());
            }
            sha.update(&buffer[..n]);
            if is_manifest || is_config {
                bytes.extend_from_slice(&buffer[..n]);
            }
        }
        if read != entry.size() {
            return Err("AAB member is truncated".into());
        }
        if is_manifest {
            package = Some(manifest(&bytes)?);
        }
        if is_config {
            fields(&bytes, &mut 50000)?;
            config = true;
        }
        if !is_signature {
            payload_bytes += read;
            entries.push((name, read, sha.finalize().to_vec()));
        }
    }
    if !config {
        return Err("AAB has no BundleConfig.pb".into());
    }
    for name in &names {
        for (at, _) in name.match_indices('/') {
            if files.contains(&name[..at]) {
                return Err("AAB file also occupies an archive directory path".into());
            }
        }
    }
    entries.sort_by(|a, b| a.0.cmp(&b.0));
    let mut hash = Sha256::new();
    for (name, length, sha) in &entries {
        hash.update((name.len() as u64).to_le_bytes());
        hash.update(name.as_bytes());
        hash.update(length.to_le_bytes());
        hash.update(sha);
    }
    Ok(
        json!({"packageName":package.ok_or("AAB has no base protobuf AndroidManifest.xml")?,"payloadSha256":hash.finalize().iter().map(|b|format!("{b:02x}")).collect::<String>(),"entries":entries.len(),"expandedBytes":payload_bytes,"debuggable":false}),
    )
}

#[cfg(test)]
pub(super) mod tests {
    use super::*;
    use std::{
        io::Write,
        path::{Path, PathBuf},
    };
    struct Fixture(PathBuf);
    impl Fixture {
        fn new() -> Self {
            let path =
                std::env::temp_dir().join(format!("spale-aab-fixture-{}", crate::core::new_uuid()));
            std::fs::create_dir(&path).unwrap();
            Self(path)
        }
        fn inspect(&self, name: &str) -> Result<Value> {
            super::inspect(&mut File::open(self.0.join(name)).unwrap())
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            assert_eq!(self.0.parent(), Some(std::env::temp_dir().as_path()));
            assert!(self
                .0
                .file_name()
                .unwrap()
                .to_string_lossy()
                .starts_with("spale-aab-fixture-"));
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }
    fn integer(mut value: u64) -> Vec<u8> {
        let mut out = Vec::new();
        while value >= 128 {
            out.push((value as u8 & 127) | 128);
            value >>= 7;
        }
        out.push(value as u8);
        out
    }
    fn field(n: u32, value: &[u8]) -> Vec<u8> {
        let mut out = integer(u64::from(n) << 3 | 2);
        out.extend(integer(value.len() as u64));
        out.extend(value);
        out
    }
    fn num(n: u32, value: u64) -> Vec<u8> {
        let mut out = integer(u64::from(n) << 3);
        out.extend(integer(value));
        out
    }
    fn attr(name: &str, value: &str, namespace: &str, compiled: Option<Vec<u8>>) -> Vec<u8> {
        let mut out = field(1, namespace.as_bytes());
        out.extend(field(2, name.as_bytes()));
        out.extend(field(3, value.as_bytes()));
        if let Some(compiled) = compiled {
            out.extend(field(6, &compiled));
        }
        out
    }
    fn xml(package: &str, debug: Option<Vec<u8>>) -> Vec<u8> {
        let mut application = field(3, b"application");
        if let Some(debug) = debug {
            application.extend(field(4, &debug));
        }
        let mut root = field(3, b"manifest");
        root.extend(field(4, &attr("package", package, "", None)));
        root.extend(field(5, &field(1, &application)));
        field(1, &root)
    }
    fn archive(path: &Path, rows: &[(&str, Vec<u8>)]) {
        let mut zip = zip::ZipWriter::new(File::create(path).unwrap());
        for (name, bytes) in rows {
            zip.start_file(
                *name,
                zip::write::SimpleFileOptions::default()
                    .compression_method(zip::CompressionMethod::Stored),
            )
            .unwrap();
            zip.write_all(bytes).unwrap();
        }
        zip.finish().unwrap();
    }
    fn rows(debuggable: bool, payload: &[u8]) -> Vec<(&'static str, Vec<u8>)> {
        vec![
            ("BundleConfig.pb", field(1, &field(1, b"1.17.0"))),
            (
                "base/manifest/AndroidManifest.xml",
                xml(
                    "com.example.fixture",
                    Some(attr(
                        "debuggable",
                        if debuggable { "true" } else { "false" },
                        ANDROID,
                        Some(field(7, &num(8, u64::from(debuggable)))),
                    )),
                ),
            ),
            ("base/dex/classes.dex", payload.to_vec()),
        ]
    }
    pub(crate) fn aab(path: &Path, debuggable: bool, payload: &[u8]) {
        archive(path, &rows(debuggable, payload));
    }
    #[test]
    fn automation_android_signing_aab_minimal_payload_and_signature_stability() {
        let f = Fixture::new();
        aab(&f.0.join("plain.aab"), false, b"dex one");
        let before = f.inspect("plain.aab").unwrap();
        assert_eq!(before["packageName"], "com.example.fixture");
        assert_eq!(before["debuggable"], false);
        let mut signed = rows(false, b"dex one");
        signed.extend([
            ("META-INF/MANIFEST.MF", b"manifest fixture".to_vec()),
            ("META-INF/SPALE.SF", b"signature fixture".to_vec()),
            ("META-INF/SPALE.RSA", b"certificate fixture".to_vec()),
        ]);
        archive(&f.0.join("signed.aab"), &signed);
        assert_eq!(before, f.inspect("signed.aab").unwrap());
        aab(&f.0.join("changed.aab"), false, b"dex two");
        assert_ne!(
            before["payloadSha256"],
            f.inspect("changed.aab").unwrap()["payloadSha256"]
        );
        signed.push(("META-INF/services/fixture", b"real payload".to_vec()));
        archive(&f.0.join("service.aab"), &signed);
        assert_ne!(
            before["payloadSha256"],
            f.inspect("service.aab").unwrap()["payloadSha256"]
        );
    }
    #[test]
    fn automation_android_signing_aab_debuggable_and_ambiguous_proto_refused() {
        assert!(manifest(&xml("com.example.fixture", None)).is_ok());
        for debug in [
            attr("debuggable", "true", ANDROID, None),
            attr("debuggable", "false", ANDROID, Some(field(7, &num(8, 1)))),
            attr(
                "debuggable",
                "@bool/debug",
                ANDROID,
                Some(field(1, &num(2, 123))),
            ),
            attr("debuggable", "false", "wrong.namespace", None),
            attr("debuggable", "", ANDROID, Some(field(7, &num(8, 2)))),
        ] {
            assert!(manifest(&xml("com.example.fixture", Some(debug))).is_err());
        }
        let mut misleading = attr("otherName", "false", ANDROID, None);
        misleading.extend(num(5, DEBUGGABLE));
        assert!(manifest(&xml("com.example.fixture", Some(misleading))).is_err());
        let good = xml("com.example.fixture", None);
        let mut duplicate = good.clone();
        duplicate.extend(&good);
        assert!(manifest(&duplicate).is_err());
        let mut oneof = good;
        oneof.extend(field(2, b" "));
        assert!(manifest(&oneof).is_err());
        for bytes in [&[0][..], &[10, 255][..], &[0x8a, 0, 0][..], &[0xff; 12][..]] {
            assert!(manifest(bytes).is_err());
        }
        assert!(manifest(&xml("com..invalid", None)).is_err());
    }
    #[test]
    fn automation_android_signing_aab_required_entries_and_debug_release() {
        let f = Fixture::new();
        aab(&f.0.join("debug.aab"), true, b"fixture");
        assert!(f.inspect("debug.aab").is_err());
        let valid = rows(false, b"fixture");
        for index in 0..2 {
            let mut missing = valid.clone();
            missing.remove(index);
            archive(&f.0.join("missing.aab"), &missing);
            assert!(f.inspect("missing.aab").is_err());
        }
        let mut malformed = valid;
        malformed[0].1 = vec![0];
        archive(&f.0.join("config.aab"), &malformed);
        assert!(f.inspect("config.aab").is_err());
    }
    #[test]
    fn automation_android_signing_aab_case_signature_and_path_aliases_refused() {
        let f = Fixture::new();
        for name in [
            "meta-inf/MANIFEST.MF",
            "META-INF/spale.SF",
            "META-INF/TOO_LONG_NAME.RSA",
            "META-INF/SIG-CUSTOM",
            "BASE/manifest/AndroidManifest.xml",
            "base",
            "base/../escape",
            "base/evil:",
            "base/trailing.",
        ] {
            let mut payload = rows(false, b"fixture");
            payload.push((name, b"extra".to_vec()));
            archive(&f.0.join("alias.aab"), &payload);
            assert!(f.inspect("alias.aab").is_err(), "{name}");
        }
        assert!(signature("assets/META-INF/CERT.RSA").is_ok_and(|s| !s));
        assert!(signature("META-INF/services/provider").is_ok_and(|s| !s));
    }
    #[test]
    fn automation_android_signing_aab_duplicate_central_and_member_bounds_refused() {
        let f = Fixture::new();
        let mut payload = rows(false, b"fixture");
        payload.extend([("same-a", vec![1]), ("same-b", vec![2])]);
        archive(&f.0.join("duplicate.aab"), &payload);
        let mut bytes = std::fs::read(f.0.join("duplicate.aab")).unwrap();
        for i in 0..bytes.len().saturating_sub(5) {
            if &bytes[i..i + 6] == b"same-b" {
                bytes[i + 5] = b'a';
            }
        }
        std::fs::write(f.0.join("duplicate.aab"), bytes).unwrap();
        assert!(f.inspect("duplicate.aab").is_err());
        let mut signed = rows(false, b"fixture");
        signed.push(("META-INF/SPALE.SF", vec![1]));
        archive(&f.0.join("bound.aab"), &signed);
        let mut bytes = std::fs::read(f.0.join("bound.aab")).unwrap();
        let header = bytes
            .windows(4)
            .enumerate()
            .filter(|(_, v)| *v == b"PK\x01\x02")
            .last()
            .unwrap()
            .0;
        bytes[header + 24..header + 28].copy_from_slice(&((MAX_FILE + 1) as u32).to_le_bytes());
        std::fs::write(f.0.join("bound.aab"), bytes).unwrap();
        assert!(f.inspect("bound.aab").is_err());
    }
    #[test]
    fn automation_android_signing_aab_proto_depth_and_node_budget_refused() {
        let mut child = field(1, &field(3, b"fixture"));
        for _ in 0..130 {
            let mut element = field(3, b"fixture");
            element.extend(field(5, &child));
            child = field(1, &element);
        }
        let mut root = field(3, b"manifest");
        root.extend(field(4, &attr("package", "com.example.fixture", "", None)));
        root.extend(field(5, &child));
        assert!(manifest(&field(1, &root)).is_err());
        let mut budget = 1;
        assert!(fields(&[8, 1, 8, 2], &mut budget).is_err());
    }
}
