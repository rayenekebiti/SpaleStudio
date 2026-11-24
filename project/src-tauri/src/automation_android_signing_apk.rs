use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeSet,
    fs::File,
    io::{Read, Seek, SeekFrom},
    time::{Duration, Instant},
};
type Result<T> = std::result::Result<T, String>;
const MAX_FILE: u64 = 512 * 1024 * 1024;
const MAX_EXPANDED: u64 = 1024 * 1024 * 1024;
fn u16at(v: &[u8], i: usize) -> Result<u16> {
    Ok(u16::from_le_bytes(
        v.get(i..i + 2)
            .ok_or("Truncated binary manifest")?
            .try_into()
            .unwrap(),
    ))
}
fn u32at(v: &[u8], i: usize) -> Result<u32> {
    Ok(u32::from_le_bytes(
        v.get(i..i + 4)
            .ok_or("Truncated binary manifest")?
            .try_into()
            .unwrap(),
    ))
}
fn read_at(file: &mut File, offset: u64, size: usize) -> Result<Vec<u8>> {
    let mut bytes = vec![0; size];
    file.seek(SeekFrom::Start(offset))
        .and_then(|_| file.read_exact(&mut bytes))
        .map_err(|_| "APK ZIP metadata is truncated")?;
    Ok(bytes)
}
pub(super) fn zip_bound(file: &mut File, limit: u64) -> Result<usize> {
    let size = file
        .metadata()
        .map_err(|_| "Cannot inspect APK/JAR size")?
        .len();
    if size < 22 || size > limit {
        return Err("APK/JAR size exceeds its supported bound".into());
    }
    let tail = read_at(file, size - size.min(65557), size.min(65557) as usize)?;
    let at = (0..tail.len() - 21)
        .rev()
        .find(|i| {
            tail[*i..].starts_with(b"PK\x05\x06")
                && u16at(&tail, *i + 20)
                    .ok()
                    .is_some_and(|n| *i + 22 + n as usize == tail.len())
        })
        .ok_or("APK/JAR lacks an exact ZIP32 end record")?;
    let header = &tail[at..];
    let count = u16at(header, 10)? as usize;
    let length = u32at(header, 12)? as u64;
    let offset = u32at(header, 16)? as u64;
    if count == 0
        || count > 20000
        || u16at(header, 4)? != 0
        || u16at(header, 6)? != 0
        || u16at(header, 8)? as usize != count
        || length > 32 * 1024 * 1024
        || length < count as u64 * 46
        || offset.checked_add(length) != Some(size - tail.len() as u64 + at as u64)
    {
        return Err(
            "APK/JAR central directory is split, ZIP64, ambiguous or exceeds its count/size bound"
                .into(),
        );
    }
    let mut cursor = offset;
    let end = offset + length;
    let mut names = BTreeSet::new();
    let mut name_bytes = 0usize;
    for _ in 0..count {
        if cursor + 46 > end {
            return Err("Truncated APK/JAR central record".into());
        }
        let row = read_at(file, cursor, 46)?;
        if !row.starts_with(b"PK\x01\x02") || u16at(&row, 34)? != 0 || u16at(&row, 8)? & 0x41 != 0 {
            return Err("Encrypted or invalid APK/JAR entry".into());
        }
        let n = u16at(&row, 28)? as usize;
        let width = 46 + n + u16at(&row, 30)? as usize + u16at(&row, 32)? as usize;
        if n == 0 || n > 2048 || cursor + width as u64 > end {
            return Err("APK/JAR entry name or metadata exceeds its bound".into());
        }
        let raw = read_at(file, cursor + 46, n)?;
        let name = std::str::from_utf8(&raw).map_err(|_| "APK/JAR entry names must be UTF-8")?;
        if name.contains(['\\', '\0'])
            || name.starts_with('/')
            || name
                .trim_end_matches('/')
                .split('/')
                .any(|p| p.is_empty() || matches!(p, "." | ".."))
        {
            return Err("APK/JAR has an ambiguous entry name".into());
        }
        name_bytes += n;
        if name_bytes > 8 * 1024 * 1024 || !names.insert(raw) {
            return Err("APK/JAR has duplicate names or exceeds the name budget".into());
        }
        cursor += width as u64;
    }
    if cursor != end {
        return Err("APK/JAR central count and size disagree".into());
    }
    Ok(count)
}
fn length8(bytes: &[u8], index: &mut usize) -> Result<usize> {
    let n = *bytes.get(*index).ok_or("Truncated UTF-8 string length")?;
    *index += 1;
    if n & 0x80 == 0 {
        Ok(n as usize)
    } else {
        let m = *bytes.get(*index).ok_or("Truncated UTF-8 string length")?;
        *index += 1;
        Ok(((n & 0x7f) as usize) << 8 | m as usize)
    }
}
fn pool_string(pool: &[u8], index: u32) -> Result<String> {
    let count = u32at(pool, 8)? as usize;
    let flags = u32at(pool, 16)?;
    let strings = u32at(pool, 20)? as usize;
    let header = u16at(pool, 2)? as usize;
    if index as usize >= count
        || count > 20000
        || header != 28
        || u32at(pool, 12)? != 0
        || u32at(pool, 24)? != 0
        || flags & !0x101 != 0
        || strings < header + count * 4
        || strings >= pool.len()
    {
        return Err("Invalid binary manifest string-pool index/layout".into());
    }
    let relative = u32at(pool, header + index as usize * 4)? as usize;
    let mut at = strings
        .checked_add(relative)
        .ok_or("Manifest string offset overflow")?;
    if flags & 0x100 != 0 {
        let units = length8(pool, &mut at)?;
        let length = length8(pool, &mut at)?;
        if length > 4096 || units > 2048 {
            return Err("Manifest string exceeds its bound".into());
        }
        let bytes = pool
            .get(at..at + length)
            .ok_or("Truncated manifest UTF-8 string")?;
        if pool.get(at + length) != Some(&0) {
            return Err("Manifest string lacks a terminator".into());
        }
        let text = std::str::from_utf8(bytes).map_err(|_| "Invalid manifest UTF-8")?;
        if text.encode_utf16().count() != units {
            return Err("Manifest UTF-8 character count disagrees".into());
        }
        Ok(text.to_owned())
    } else {
        let first = u16at(pool, at)?;
        at += 2;
        let length = if first & 0x8000 != 0 {
            let next = u16at(pool, at)?;
            at += 2;
            ((first & 0x7fff) as usize) << 16 | next as usize
        } else {
            first as usize
        };
        if length > 2048 {
            return Err("Manifest UTF-16 string exceeds its bound".into());
        }
        let bytes = pool
            .get(at..at + length * 2)
            .ok_or("Truncated manifest UTF-16 string")?;
        if u16at(pool, at + length * 2)? != 0 {
            return Err("Manifest string lacks a terminator".into());
        }
        String::from_utf16(
            &bytes
                .chunks_exact(2)
                .map(|v| u16::from_le_bytes([v[0], v[1]]))
                .collect::<Vec<_>>(),
        )
        .map_err(|_| "Invalid manifest UTF-16".into())
    }
}
fn package(bytes: &[u8]) -> Result<String> {
    if bytes.len() > 4 * 1024 * 1024
        || bytes.len() < 8
        || u16at(bytes, 0)? != 3
        || u16at(bytes, 2)? != 8
        || u32at(bytes, 4)? as usize != bytes.len()
    {
        return Err("APK AndroidManifest.xml must be bounded compiled Android XML".into());
    }
    let mut offset = 8usize;
    let mut pool = None;
    let mut package = None;
    let mut roots = 0usize;
    let mut chunks = 0usize;
    let mut stack: Vec<(u32, String)> = Vec::new();
    while offset < bytes.len() {
        chunks += 1;
        if chunks > 20000 {
            return Err("Binary manifest exceeds its chunk bound".into());
        }
        let kind = u16at(bytes, offset)?;
        let header = u16at(bytes, offset + 2)? as usize;
        let size = u32at(bytes, offset + 4)? as usize;
        if header < 8
            || size < header
            || offset.checked_add(size).is_none_or(|end| end > bytes.len())
        {
            return Err("Invalid binary manifest chunk range".into());
        }
        let chunk = &bytes[offset..offset + size];
        if kind == 1 {
            if pool.is_some() || header != 28 || roots != 0 {
                return Err("Ambiguous binary manifest string pool".into());
            }
            pool = Some(chunk);
        }
        if kind == 0x0102 {
            if header != 16 || size < 36 {
                return Err("Invalid binary manifest start element".into());
            }
            let strings = pool.ok_or("Manifest element precedes its string pool")?;
            let name = pool_string(strings, u32at(chunk, 20)?)?;
            let attr_start = u16at(chunk, 24)? as usize;
            let attr_size = u16at(chunk, 26)? as usize;
            let count = u16at(chunk, 28)? as usize;
            if attr_start < 20
                || attr_size != 20
                || count > 512
                || 16 + attr_start + count * attr_size > size
            {
                return Err("Invalid binary manifest attributes".into());
            }
            let ns = u32at(chunk, 16)?;
            if stack.is_empty() {
                roots += 1;
                if roots != 1 || name != "manifest" || ns != u32::MAX {
                    return Err("APK requires one unnamespaced manifest root".into());
                }
            } else if name == "manifest" {
                return Err("APK has a nested manifest element".into());
            }
            if stack.len() >= 256 {
                return Err("APK manifest exceeds its element depth bound".into());
            }
            if name == "manifest" {
                for n in 0..count {
                    let at = 16 + attr_start + n * attr_size;
                    let attr = &chunk[at..at + 20];
                    if pool_string(strings, u32at(attr, 4)?)? == "package" {
                        if package.is_some()
                            || u32at(attr, 0)? != u32::MAX
                            || u16at(attr, 12)? != 8
                            || attr[15] != 3
                        {
                            return Err(
                                "APK package attribute must be one unnamespaced string".into()
                            );
                        }
                        let value = pool_string(strings, u32at(attr, 16)?)?;
                        let raw = u32at(attr, 8)?;
                        if raw != u32::MAX && pool_string(strings, raw)? != value {
                            return Err("APK package raw and typed values disagree".into());
                        }
                        package = Some(value);
                    }
                }
            }
            stack.push((ns, name));
        } else if kind == 0x0103 {
            if header != 16 || size != 24 {
                return Err("Invalid binary manifest end element".into());
            }
            let strings = pool.ok_or("Manifest end precedes string pool")?;
            let end = (u32at(chunk, 16)?, pool_string(strings, u32at(chunk, 20)?)?);
            if stack.pop().as_ref() != Some(&end) {
                return Err("APK manifest end elements are unbalanced".into());
            }
        } else if kind == 0x0104 && stack.is_empty() {
            return Err("APK has text outside its manifest root".into());
        } else if !matches!(kind, 1 | 0x0180 | 0x0100 | 0x0101 | 0x0104) {
            return Err("Unsupported binary manifest chunk".into());
        }
        offset += size;
    }
    if roots != 1 || !stack.is_empty() {
        return Err("APK manifest root is absent or unclosed".into());
    }
    let package = package.ok_or("Compiled manifest has no package namespace")?;
    if package.len() > 255
        || package.split('.').count() < 2
        || package.split('.').any(|p| {
            p.is_empty()
                || !p
                    .bytes()
                    .next()
                    .is_some_and(|b| b.is_ascii_alphabetic() || b == b'_')
                || !p.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
        })
    {
        return Err("Compiled APK package namespace is invalid".into());
    }
    Ok(package)
}
fn signature(name: &str) -> bool {
    let upper = name.to_ascii_uppercase();
    let Some(part) = upper.strip_prefix("META-INF/") else {
        return false;
    };
    !part.contains('/')
        && (part == "MANIFEST.MF"
            || [".SF", ".RSA", ".DSA", ".EC"]
                .iter()
                .any(|ext| part.ends_with(ext)))
}
pub(super) fn inspect(file: &mut File) -> Result<Value> {
    let count = zip_bound(file, MAX_FILE)?;
    let start = Instant::now();
    let mut zip = zip::ZipArchive::with_config(
        zip::read::Config {
            archive_offset: zip::read::ArchiveOffset::Known(0),
        },
        file,
    )
    .map_err(|_| "APK ZIP cannot be parsed")?;
    if zip.len() != count {
        return Err("APK ZIP parser hid duplicate entries".into());
    }
    let mut entries = Vec::new();
    let mut total = 0u64;
    let mut archive_total = 0u64;
    let mut package_name = None;
    for index in 0..zip.len() {
        let mut entry = zip
            .by_index(index)
            .map_err(|_| "APK member is encrypted or corrupt")?;
        if entry.name().as_bytes() != entry.name_raw() {
            return Err("APK Unicode entry aliases are unsupported".into());
        }
        if entry.is_symlink()
            || entry
                .unix_mode()
                .is_some_and(|mode| !matches!(mode & 0o170000, 0 | 0o100000 | 0o040000))
        {
            return Err("APK special/link entries are unsupported".into());
        }
        if entry.size() > MAX_FILE {
            return Err("APK member exceeds 512 MiB".into());
        }
        archive_total = archive_total
            .checked_add(entry.size())
            .ok_or("APK expanded size overflow")?;
        if archive_total > MAX_EXPANDED {
            return Err(
                "APK archive including signature metadata exceeds 1 GiB expanded bytes".into(),
            );
        }
        if entry.is_dir() {
            if entry.size() != 0 {
                return Err("APK directory entries cannot contain payload bytes".into());
            }
            continue;
        }
        let is_signature = signature(entry.name());
        if !is_signature {
            total += entry.size();
        }
        let mut sha = Sha256::new();
        let mut buffer = [0u8; 65536];
        let mut count = 0u64;
        let mut manifest = Vec::new();
        let is_manifest = entry.name() == "AndroidManifest.xml";
        loop {
            if start.elapsed() > Duration::from_secs(180) {
                return Err("APK payload verification exceeded 180 seconds".into());
            }
            let n = entry
                .read(&mut buffer)
                .map_err(|_| "APK entry CRC/decompression failed")?;
            if n == 0 {
                break;
            }
            count += n as u64;
            if count > entry.size() {
                return Err("APK expanded member changed size".into());
            }
            sha.update(&buffer[..n]);
            if is_manifest {
                if count > 4 * 1024 * 1024 {
                    return Err("APK manifest exceeds 4 MiB".into());
                }
                manifest.extend_from_slice(&buffer[..n]);
            }
        }
        if count != entry.size() {
            return Err("APK member has a truncated payload".into());
        }
        if is_signature {
            continue;
        }
        if is_manifest {
            if package_name.is_some() {
                return Err("Duplicate APK manifest".into());
            }
            package_name = Some(package(&manifest)?);
        }
        entries.push((entry.name().to_owned(), count, sha.finalize().to_vec()));
    }
    entries.sort_by(|a, b| a.0.cmp(&b.0));
    let mut payload = Sha256::new();
    for (name, size, sha) in &entries {
        payload.update((name.len() as u64).to_le_bytes());
        payload.update(name.as_bytes());
        payload.update(size.to_le_bytes());
        payload.update(sha);
    }
    Ok(
        json!({"packageName":package_name.ok_or("APK has no compiled AndroidManifest.xml")?,"payloadSha256":payload.finalize().iter().map(|b|format!("{b:02x}")).collect::<String>(),"entries":entries.len(),"expandedBytes":total}),
    )
}

#[cfg(test)]
pub(super) mod tests {
    use super::*;
    use std::io::{Cursor, Write};
    pub(crate) fn manifest(package: &str) -> Vec<u8> {
        let strings = ["manifest", "package", package];
        let mut pool = vec![0u8; 28 + 12];
        let start = pool.len();
        for (index, text) in strings.iter().enumerate() {
            let offset = (pool.len() - start) as u32;
            pool[28 + index * 4..32 + index * 4].copy_from_slice(&offset.to_le_bytes());
            pool.push(text.len() as u8);
            pool.push(text.len() as u8);
            pool.extend_from_slice(text.as_bytes());
            pool.push(0);
        }
        while pool.len() % 4 != 0 {
            pool.push(0)
        }
        pool[0..2].copy_from_slice(&1u16.to_le_bytes());
        pool[2..4].copy_from_slice(&28u16.to_le_bytes());
        let len = pool.len() as u32;
        pool[4..8].copy_from_slice(&len.to_le_bytes());
        pool[8..12].copy_from_slice(&3u32.to_le_bytes());
        pool[16..20].copy_from_slice(&0x100u32.to_le_bytes());
        pool[20..24].copy_from_slice(&(start as u32).to_le_bytes());
        let mut element = vec![0u8; 56];
        element[0..2].copy_from_slice(&0x102u16.to_le_bytes());
        element[2..4].copy_from_slice(&16u16.to_le_bytes());
        element[4..8].copy_from_slice(&56u32.to_le_bytes());
        element[16..20].copy_from_slice(&u32::MAX.to_le_bytes());
        element[24..26].copy_from_slice(&20u16.to_le_bytes());
        element[26..28].copy_from_slice(&20u16.to_le_bytes());
        element[28..30].copy_from_slice(&1u16.to_le_bytes());
        element[36..40].copy_from_slice(&u32::MAX.to_le_bytes());
        element[40..44].copy_from_slice(&1u32.to_le_bytes());
        element[44..48].copy_from_slice(&2u32.to_le_bytes());
        element[48..50].copy_from_slice(&8u16.to_le_bytes());
        element[51] = 3;
        element[52..56].copy_from_slice(&2u32.to_le_bytes());
        let mut end = vec![0u8; 24];
        end[0..2].copy_from_slice(&0x103u16.to_le_bytes());
        end[2..4].copy_from_slice(&16u16.to_le_bytes());
        end[4..8].copy_from_slice(&24u32.to_le_bytes());
        end[16..20].copy_from_slice(&u32::MAX.to_le_bytes());
        let mut xml = vec![3, 0, 8, 0];
        xml.extend_from_slice(
            &(8 + pool.len() as u32 + element.len() as u32 + end.len() as u32).to_le_bytes(),
        );
        xml.extend(pool);
        xml.extend(element);
        xml.extend(end);
        xml
    }
    pub(crate) fn apk(path: &std::path::Path, extra_signature: bool, payload: &[u8]) {
        let file = File::create(path).unwrap();
        let mut writer = zip::ZipWriter::new(file);
        for (name, data) in [
            ("AndroidManifest.xml", manifest("example.app")),
            ("classes.dex", payload.to_vec()),
        ] {
            writer
                .start_file(name, zip::write::SimpleFileOptions::default())
                .unwrap();
            writer.write_all(&data).unwrap();
        }
        if extra_signature {
            writer
                .start_file(
                    "META-INF/FIXTURE.SF",
                    zip::write::SimpleFileOptions::default(),
                )
                .unwrap();
            writer.write_all(b"signature only").unwrap();
        }
        writer.finish().unwrap();
    }
    #[test]
    fn automation_android_signing_apk_parses_namespace_and_rejects_malformed_axml() {
        let valid = manifest("example.app");
        assert_eq!(package(&valid).unwrap(), "example.app");
        for length in 0..valid.len() {
            assert!(package(&valid[..length]).is_err());
        }
        let mut invalid = valid.clone();
        invalid[4..8].copy_from_slice(&u32::MAX.to_le_bytes());
        assert!(package(&invalid).is_err());
        assert!(package(&manifest("../other")).is_err());
        let mut offset = valid;
        offset[8 + 28..8 + 32].copy_from_slice(&u32::MAX.to_le_bytes());
        assert!(package(&offset).is_err());
    }
    #[test]
    fn automation_android_signing_apk_requires_one_balanced_unnamespaced_root() {
        let valid = manifest("example.app");
        let start = 8 + u32at(&valid, 12).unwrap() as usize;
        let finish = valid.len() - 24;
        let sized = |mut bytes: Vec<u8>| {
            let n = bytes.len() as u32;
            bytes[4..8].copy_from_slice(&n.to_le_bytes());
            bytes
        };
        let mut qualified = valid.clone();
        qualified[start + 16..start + 20].copy_from_slice(&0u32.to_le_bytes());
        assert!(package(&qualified).is_err());
        let mut wrong_end = valid.clone();
        wrong_end[finish + 20..finish + 24].copy_from_slice(&1u32.to_le_bytes());
        assert!(package(&wrong_end).is_err());
        assert!(package(&sized(valid[..finish].to_vec())).is_err());
        let mut nested = valid[..finish].to_vec();
        nested.extend_from_slice(&valid[start..]);
        nested.extend_from_slice(&valid[finish..]);
        assert!(package(&sized(nested)).is_err());
        let mut second = valid.clone();
        second.extend_from_slice(&valid[start..]);
        assert!(package(&sized(second)).is_err());
        let mut nonroot = valid;
        nonroot[start + 20..start + 24].copy_from_slice(&1u32.to_le_bytes());
        assert!(package(&nonroot).is_err());
    }
    #[test]
    fn automation_android_signing_apk_witness_excludes_only_signature_metadata() {
        let root =
            std::env::temp_dir().join(format!("spale-signing-apk-{}", crate::core::new_uuid()));
        fs_create(&root);
        let source = root.join("source.apk");
        let signed = root.join("signed.apk");
        apk(&source, false, b"code");
        apk(&signed, true, b"code");
        let a = inspect(&mut File::open(&source).unwrap()).unwrap();
        assert_eq!(a, inspect(&mut File::open(&signed).unwrap()).unwrap());
        apk(&signed, true, b"different");
        assert_ne!(a, inspect(&mut File::open(&signed).unwrap()).unwrap());
        std::fs::remove_dir_all(root).unwrap();
    }
    fn fs_create(path: &std::path::Path) {
        std::fs::create_dir(path).unwrap();
    }
    #[test]
    fn automation_android_signing_apk_bounds_central_before_library_allocation() {
        let mut writer = zip::ZipWriter::new(Cursor::new(Vec::new()));
        writer
            .start_file("one", zip::write::SimpleFileOptions::default())
            .unwrap();
        let mut bytes = writer.finish().unwrap().into_inner();
        let end = bytes.len() - 22;
        bytes[end + 8..end + 12].copy_from_slice(&[0xfe, 0xff, 0xfe, 0xff]);
        let root =
            std::env::temp_dir().join(format!("spale-signing-bounds-{}", crate::core::new_uuid()));
        fs_create(&root);
        let path = root.join("input.zip");
        std::fs::write(&path, &bytes).unwrap();
        assert!(zip_bound(&mut File::open(&path).unwrap(), MAX_FILE).is_err());
        std::fs::remove_dir_all(root).unwrap();
        assert!(signature("META-INF/CERT.RSA"));
        assert!(!signature("assets/META-INF/CERT.RSA"));
        assert!(!signature("META-INF/services/provider"));
    }
    #[test]
    fn automation_android_signing_apk_bounds_signature_metadata_too() {
        let root = std::env::temp_dir().join(format!(
            "spale-signing-signature-bounds-{}",
            crate::core::new_uuid()
        ));
        fs_create(&root);
        let path = root.join("fixture.apk");
        apk(&path, true, b"code");
        let mut bytes = std::fs::read(&path).unwrap();
        let name = b"META-INF/FIXTURE.SF";
        let start = bytes
            .windows(46 + name.len())
            .position(|p| p.starts_with(b"PK\x01\x02") && &p[46..] == name)
            .unwrap();
        bytes[start + 24..start + 28].copy_from_slice(&((MAX_FILE + 1) as u32).to_le_bytes());
        std::fs::write(&path, bytes).unwrap();
        assert!(inspect(&mut File::open(&path).unwrap()).is_err());
        std::fs::remove_dir_all(root).unwrap();
    }
}
