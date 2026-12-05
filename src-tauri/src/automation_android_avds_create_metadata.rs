use quick_xml::{events::Event, Reader};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};

const XML_LIMIT: usize = 4 * 1024 * 1024;
const NODE_LIMIT: usize = 65_536;
const PROFILE_LIMIT: usize = 2_048;
const MANIFEST_LIMIT: usize = 128 * 1024;

pub(super) struct Node {
    pub(super) local: String,
    pub(super) namespace: String,
    pub(super) parent: Option<usize>,
    pub(super) attributes: BTreeMap<String, String>,
    pub(super) text: String,
    pub(super) children: usize,
}

struct Scope {
    node: usize,
    qualified: String,
    namespaces: BTreeMap<String, String>,
}

fn error(detail: &str) -> String {
    format!("Unsupported Android SDK metadata: {detail}")
}

fn xml_character(character: char) -> bool {
    matches!(character as u32, 0x9 | 0xa | 0xd | 0x20..=0xd7ff | 0xe000..=0xfffd | 0x10000..=0x10ffff)
}

fn utf8(bytes: &[u8]) -> Result<&str, String> {
    let value = std::str::from_utf8(bytes).map_err(|_| error("UTF-8 is required"))?;
    if !value.chars().all(xml_character) {
        return Err(error("invalid XML character"));
    }
    Ok(value)
}

fn reference(value: &str) -> Result<char, String> {
    let character = match value {
        "amp" => '&',
        "lt" => '<',
        "gt" => '>',
        "quot" => '"',
        "apos" => '\'',
        _ => {
            let (digits, radix) = if let Some(digits) = value.strip_prefix("#x") {
                (digits, 16)
            } else if let Some(digits) = value.strip_prefix('#') {
                (digits, 10)
            } else {
                return Err(error("custom XML entities are forbidden"));
            };
            if digits.is_empty()
                || digits.len() > 8
                || !digits.chars().all(|c| c.is_ascii() && c.is_digit(radix))
            {
                return Err(error("invalid numeric XML reference"));
            }
            char::from_u32(
                u32::from_str_radix(digits, radix)
                    .map_err(|_| error("invalid numeric XML reference"))?,
            )
            .ok_or_else(|| error("invalid numeric XML reference"))?
        }
    };
    if !xml_character(character) {
        return Err(error("invalid referenced XML character"));
    }
    Ok(character)
}

fn decoded(bytes: &[u8]) -> Result<String, String> {
    let value = utf8(bytes)?;
    let mut remaining = value;
    let mut result = String::with_capacity(value.len());
    while let Some(index) = remaining.find('&') {
        result.push_str(&remaining[..index]);
        remaining = &remaining[index + 1..];
        let end = remaining
            .find(';')
            .ok_or_else(|| error("unterminated XML reference"))?;
        result.push(reference(&remaining[..end])?);
        remaining = &remaining[end + 1..];
    }
    result.push_str(remaining);
    Ok(result)
}

fn qualified_name(value: &str) -> Result<(&str, &str), String> {
    fn component(value: &str) -> bool {
        let mut bytes = value.bytes();
        matches!(bytes.next(), Some(c) if c.is_ascii_alphabetic() || c == b'_')
            && bytes.all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-' | b'.'))
    }
    let (prefix, local) = value.split_once(':').unwrap_or(("", value));
    if value.len() > 256
        || !component(local)
        || (!prefix.is_empty() && !component(prefix))
        || value.starts_with(':')
    {
        return Err(error("invalid XML qualified name"));
    }
    Ok((prefix, local))
}

fn resolve(prefix: &str, namespaces: &BTreeMap<String, String>) -> Result<String, String> {
    if prefix.is_empty() {
        return Ok(namespaces.get("").cloned().unwrap_or_default());
    }
    namespaces
        .get(prefix)
        .cloned()
        .ok_or_else(|| error("unbound XML namespace prefix"))
}

fn add_node(
    start: &quick_xml::events::BytesStart<'_>,
    stack: &mut Vec<Scope>,
    nodes: &mut Vec<Node>,
) -> Result<(), String> {
    if stack.len() >= 40 || nodes.len() >= NODE_LIMIT {
        return Err(error("XML structure limit exceeded"));
    }
    let qualified = utf8(start.name().as_ref())?.to_owned();
    let (prefix, local) = qualified_name(&qualified)?;
    let mut namespaces = stack
        .last()
        .map(|scope| scope.namespaces.clone())
        .unwrap_or_else(|| {
            BTreeMap::from([("xml".into(), "http://www.w3.org/XML/1998/namespace".into())])
        });
    let mut attributes = BTreeMap::new();
    for (index, attribute) in start.attributes().enumerate() {
        if index >= 64 {
            return Err(error("too many XML attributes"));
        }
        let attribute = attribute.map_err(|_| error("invalid or duplicate XML attribute"))?;
        if attribute.value.as_ref().contains(&b'<') {
            return Err(error("unescaped XML attribute delimiter"));
        }
        let key = utf8(attribute.key.as_ref())?.to_owned();
        qualified_name(&key)?;
        let value = decoded(attribute.value.as_ref())?;
        if value.len() > 16 * 1024 || attributes.insert(key.clone(), value.clone()).is_some() {
            return Err(error("oversized or duplicate XML attribute"));
        }
        let namespace_prefix = if key == "xmlns" {
            Some("")
        } else {
            key.strip_prefix("xmlns:")
        };
        if let Some(namespace_prefix) = namespace_prefix {
            if value.len() > 256 {
                return Err(error("XML namespace URI exceeds its bound"));
            }
            if namespace_prefix == "xmlns"
                || (namespace_prefix == "xml" && value != "http://www.w3.org/XML/1998/namespace")
                || (!namespace_prefix.is_empty() && value.is_empty())
                || (value == "http://www.w3.org/XML/1998/namespace" && namespace_prefix != "xml")
                || value == "http://www.w3.org/2000/xmlns/"
            {
                return Err(error("invalid XML namespace binding"));
            }
            namespaces.insert(namespace_prefix.into(), value);
        }
    }
    if prefix == "xmlns" {
        return Err(error("reserved element namespace"));
    }
    let namespace = resolve(prefix, &namespaces)?;
    let mut expanded_attributes = BTreeSet::new();
    for key in attributes
        .keys()
        .filter(|key| *key != "xmlns" && !key.starts_with("xmlns:"))
    {
        let (prefix, local) = qualified_name(key)?;
        let namespace = if prefix.is_empty() {
            String::new()
        } else {
            resolve(prefix, &namespaces)?
        };
        if !expanded_attributes.insert((namespace, local)) {
            return Err(error("duplicate expanded XML attribute"));
        }
    }
    let parent = stack.last().map(|scope| scope.node);
    if let Some(parent) = parent {
        nodes[parent].children += 1;
    }
    let node = nodes.len();
    nodes.push(Node {
        local: local.into(),
        namespace,
        parent,
        attributes,
        text: String::new(),
        children: 0,
    });
    stack.push(Scope {
        node,
        qualified,
        namespaces,
    });
    Ok(())
}

pub(super) fn xml_nodes(xml: &[u8]) -> Result<Vec<Node>, String> {
    if xml.is_empty() || xml.len() > XML_LIMIT {
        return Err(error("XML size limit exceeded"));
    }
    utf8(xml)?;
    let mut reader = Reader::from_reader(xml);
    reader.config_mut().check_comments = true;
    reader.config_mut().check_end_names = true;
    let mut nodes = Vec::new();
    let mut stack: Vec<Scope> = Vec::new();
    let mut closed = false;
    let mut declaration_allowed = true;
    let mut events = 0usize;
    loop {
        events += 1;
        if events > 200_000 {
            return Err(error("XML event limit exceeded"));
        }
        let event = reader.read_event().map_err(|_| error("malformed XML"))?;
        match event {
            Event::Start(start) => {
                if closed {
                    return Err(error("multiple XML roots"));
                }
                declaration_allowed = false;
                add_node(&start, &mut stack, &mut nodes)?;
            }
            Event::Empty(start) => {
                if closed {
                    return Err(error("multiple XML roots"));
                }
                declaration_allowed = false;
                add_node(&start, &mut stack, &mut nodes)?;
                stack.pop();
                closed = stack.is_empty();
            }
            Event::End(end) => {
                let scope = stack
                    .pop()
                    .ok_or_else(|| error("unexpected closing XML element"))?;
                if end.name().as_ref() != scope.qualified.as_bytes() {
                    return Err(error("mismatched XML element"));
                }
                closed = stack.is_empty();
            }
            Event::Text(text) => {
                let raw: &[u8] = text.as_ref();
                if raw.windows(3).any(|window| window == b"]]>") {
                    return Err(error("unescaped CDATA terminator"));
                }
                let value = decoded(text.as_ref())?;
                if let Some(scope) = stack.last() {
                    nodes[scope.node].text.push_str(&value);
                } else if !value.chars().all(|c| matches!(c, ' ' | '\t' | '\r' | '\n')) {
                    return Err(error("text outside XML root"));
                }
                declaration_allowed = false;
            }
            Event::GeneralRef(entity) => {
                let value = reference(utf8(entity.as_ref())?)?;
                let scope = stack
                    .last()
                    .ok_or_else(|| error("reference outside XML root"))?;
                nodes[scope.node].text.push(value);
            }
            Event::CData(text) => {
                let scope = stack
                    .last()
                    .ok_or_else(|| error("CDATA outside XML root"))?;
                nodes[scope.node].text.push_str(utf8(text.as_ref())?);
            }
            Event::Decl(declaration) => {
                if !declaration_allowed {
                    return Err(error("unsupported XML declaration"));
                }
                let declaration =
                    quick_xml::events::BytesStart::from_content(utf8(declaration.as_ref())?, 3);
                let mut last = 0usize;
                for attribute in declaration.attributes() {
                    let attribute =
                        attribute.map_err(|_| error("invalid XML declaration attribute"))?;
                    let order = match (attribute.key.as_ref(), attribute.value.as_ref()) {
                        (b"version", b"1.0") => 1,
                        (b"encoding", value) if value.eq_ignore_ascii_case(b"utf-8") => 2,
                        (b"standalone", b"yes" | b"no") => 3,
                        _ => return Err(error("unsupported XML declaration attribute")),
                    };
                    if order <= last || (last == 0 && order != 1) {
                        return Err(error("ambiguous XML declaration"));
                    }
                    last = order;
                }
                if last == 0 {
                    return Err(error("missing XML version"));
                }
                declaration_allowed = false;
            }
            Event::Comment(_) => {
                declaration_allowed = false;
            }
            Event::DocType(_) | Event::PI(_) => {
                return Err(error("DTD and processing instructions are forbidden"))
            }
            Event::Eof => break,
        }
    }
    if nodes.is_empty() || !stack.is_empty() || !closed {
        return Err(error("incomplete XML document"));
    }
    Ok(nodes)
}

fn clean_label(value: &str, limit: usize) -> Result<String, String> {
    let value = value.trim();
    if value.is_empty() || value.len() > limit || value.chars().any(char::is_control) {
        return Err(error("invalid profile field"));
    }
    Ok(value.into())
}

pub(super) fn profiles(xml: &[u8]) -> Result<Vec<Value>, String> {
    let nodes = xml_nodes(xml)?;
    let root = &nodes[0];
    let version = root
        .namespace
        .strip_prefix("http://schemas.android.com/sdk/devices/")
        .unwrap_or("");
    if root.local != "devices"
        || version.is_empty()
        || version.len() > 2
        || !version.bytes().all(|c| c.is_ascii_digit())
        || version.starts_with('0')
    {
        return Err(error("Android devices document required"));
    }
    if !root.text.trim().is_empty() || nodes.iter().any(|node| node.namespace != root.namespace) {
        return Err(error("unexpected profile namespace or text"));
    }
    let mut children = vec![Vec::new(); nodes.len()];
    for (index, node) in nodes.iter().enumerate() {
        if let Some(parent) = node.parent {
            children[parent].push(index);
        }
    }
    let mut result = BTreeMap::new();
    for (index, device) in nodes
        .iter()
        .enumerate()
        .filter(|(_, node)| node.parent == Some(0))
    {
        if device.local != "device"
            || !device.text.trim().is_empty()
            || result.len() >= PROFILE_LIMIT
        {
            return Err(error("invalid or excessive device profiles"));
        }
        let field = |key: &str, limit: usize| -> Result<String, String> {
            let mut fields = children[index]
                .iter()
                .map(|index| &nodes[*index])
                .filter(|node| node.local == key);
            let node = fields
                .next()
                .ok_or_else(|| error("missing profile identity field"))?;
            if fields.next().is_some() || node.children != 0 {
                return Err(error("ambiguous profile identity field"));
            }
            clean_label(&node.text, limit)
        };
        let id = field("id", 128)?;
        if id.starts_with('-')
            || id.bytes().all(|c| c.is_ascii_digit())
            || !id.bytes().all(|c| {
                c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-' | b'.' | b' ' | b'(' | b')')
            })
        {
            return Err(error(
                "profile ID must be a safe exact name, not a numeric index",
            ));
        }
        let value =
            json!({"id":id,"name":field("name",256)?,"manufacturer":field("manufacturer",256)?});
        if result.insert(id, value).is_some() {
            return Err(error("duplicate or ambiguous profile ID"));
        }
    }
    Ok(result.into_values().collect())
}

pub(super) fn package_id(xml: &[u8]) -> Result<String, String> {
    let nodes = xml_nodes(xml)?;
    if nodes[0].local != "repository" {
        return Err(error("SDK repository document required"));
    }
    let mut packages = nodes.iter().filter(|node| node.local == "localPackage");
    let package = packages
        .next()
        .ok_or_else(|| error("local package is missing"))?;
    if packages.next().is_some() || package.parent != Some(0) {
        return Err(error("exactly one direct local package is required"));
    }
    let id = package
        .attributes
        .get("path")
        .ok_or_else(|| error("local package path is missing"))?;
    let parts: Vec<_> = id.split(';').collect();
    if parts.len() != 4
        || parts[0] != "system-images"
        || !parts[1].starts_with("android-")
        || parts[1].len() <= 8
        || parts.iter().any(|part| {
            part.is_empty()
                || part.len() > 128
                || matches!(*part, "." | "..")
                || part.ends_with('.')
                || !part
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-' | b'.'))
        })
    {
        return Err(error("invalid system-image package identity"));
    }
    Ok(id.clone())
}

pub(super) fn class_path(manifest: &[u8]) -> Result<Vec<String>, String> {
    if manifest.len() > MANIFEST_LIMIT {
        return Err(error("JAR manifest size limit exceeded"));
    }
    let text = std::str::from_utf8(manifest).map_err(|_| error("manifest must be UTF-8"))?;
    if text
        .chars()
        .any(|c| c.is_control() && !matches!(c, '\r' | '\n'))
    {
        return Err(error("invalid manifest control character"));
    }
    let normalized = text.replace("\r\n", "\n").replace('\r', "\n");
    let mut attributes = BTreeMap::<String, String>::new();
    let mut current: Option<String> = None;
    for line in normalized.split('\n') {
        if line.is_empty() {
            break;
        }
        if let Some(tail) = line.strip_prefix(' ') {
            let key = current
                .as_ref()
                .ok_or_else(|| error("orphan manifest continuation"))?;
            let value = attributes.get_mut(key).unwrap();
            value.push_str(tail);
            if value.len() > 65_535 {
                return Err(error("manifest attribute limit exceeded"));
            }
        } else {
            let (key, value) = line
                .split_once(": ")
                .ok_or_else(|| error("malformed manifest attribute"))?;
            if key.is_empty()
                || key.len() > 70
                || !key
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-'))
                || !key.as_bytes()[0].is_ascii_alphanumeric()
                || value.len() > 65_535
                || attributes.len() >= 256
            {
                return Err(error("invalid manifest attribute"));
            }
            let key = key.to_ascii_lowercase();
            if attributes.insert(key.clone(), value.into()).is_some() {
                return Err(error("duplicate manifest attribute"));
            }
            current = Some(key);
        }
    }
    let mut result = Vec::new();
    for entry in attributes
        .get("class-path")
        .map(String::as_str)
        .unwrap_or("")
        .split(' ')
        .filter(|entry| !entry.is_empty())
    {
        if result.len() >= 512
            || entry.len() > 1_024
            || !entry
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-' | b'.' | b'/'))
            || entry.split('/').any(|part| part.is_empty() || part == ".")
        {
            return Err(error("unsafe or excessive JAR Class-Path entries"));
        }
        result.push(entry.into());
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn document(devices: &str) -> String {
        format!(
            "<d:devices xmlns:d=\"http://schemas.android.com/sdk/devices/4\">{devices}</d:devices>"
        )
    }
    fn device(id: &str) -> String {
        format!("<d:device><d:id>{id}</d:id><d:name>Phone &amp; &#x44;isplay</d:name><d:manufacturer>Fixture</d:manufacturer><d:hardware><d:screen/></d:hardware></d:device>")
    }

    #[test]
    fn automation_avd_metadata_profiles_decode_exact_ids_and_bound_structure() {
        let value = profiles(document(&device("medium_phone")).as_bytes()).unwrap();
        assert!(profiles(document(&device("4in WVGA (Nexus S)")).as_bytes()).is_ok());
        assert_eq!(
            value,
            json!([{"id":"medium_phone","name":"Phone & Display","manufacturer":"Fixture"}])
                .as_array()
                .unwrap()
                .clone()
        );
        assert!(profiles(document(&device("12")).as_bytes()).is_err());
        assert!(
            profiles(document(&format!("{}{}", device("pixel"), device("pixel"))).as_bytes())
                .is_err()
        );
        assert!(profiles(
            document(
                &device("pixel")
                    .replace("<d:id>pixel</d:id>", "<d:id>pixel</d:id><d:id>other</d:id>")
            )
            .as_bytes()
        )
        .is_err());
        assert!(
            profiles(document(&device("pixel").replace("&amp;", "&external;")).as_bytes()).is_err()
        );
        assert!(profiles(&vec![b' '; XML_LIMIT + 1]).is_err());
        assert!(profiles(
            document(&device("pixel").replace(
                "<d:screen/>",
                &format!("{}{}", "<d:x>".repeat(41), "</d:x>".repeat(41))
            ))
            .as_bytes()
        )
        .is_err());
    }

    #[test]
    fn automation_avd_metadata_xml_refuses_ambiguous_documents_and_authority() {
        for bad in [
            "<!DOCTYPE x [<!ENTITY secret SYSTEM 'file:///private'>]><repository/>",
            "<repository><?x value?></repository>",
            "<repository/><repository/>",
            "<repository><child></repository>",
            "<x:repository/>",
            "<repository xmlns:a='urn:x' xmlns:b='urn:x' a:path='a' b:path='b'/>",
            "<repository path='&#0;'/>",
            "<repository path='&unknown;'/>",
            "<repository>&#xD800;</repository>",
        ] {
            assert!(xml_nodes(bad.as_bytes()).is_err(), "accepted {bad}");
        }
        assert!(xml_nodes(b"<?xml version='1.0' encoding='ISO-8859-1'?><repository/>").is_err());
        assert!(xml_nodes(b"<?xml version='1.0' version='1.0'?><repository/>").is_err());
        assert!(xml_nodes(b"<?xml version='1.0' extra='ignored'?><repository/>").is_err());
        assert!(xml_nodes(b"<repository path='unescaped<value'/>").is_err());
        assert!(xml_nodes(b"<repository>unescaped]]></repository>").is_err());
        assert!(xml_nodes(b"<?xml version='1.0' encoding='UTF-8'?><repository><![CDATA[plain & text]]></repository>").is_ok());
    }

    #[test]
    fn automation_avd_metadata_requires_one_local_system_image_package() {
        let good="<r:repository xmlns:r='http://schemas.android.com/repository/android/common/02'><localPackage path='system-images;android-35;google_apis;x86_64'><display-name>Fixture</display-name></localPackage></r:repository>";
        assert_eq!(
            package_id(good.as_bytes()).unwrap(),
            "system-images;android-35;google_apis;x86_64"
        );
        for bad in [good.replace("system-images;android-35;google_apis;x86_64","platforms;android-35"),good.replace("google_apis","../escape"),good.replace("</r:repository>","<localPackage path='system-images;android-35;other;x86_64'/></r:repository>"),"<repository><wrapper><localPackage path='system-images;android-35;google_apis;x86_64'/></wrapper></repository>".into()] {
            assert!(package_id(bad.as_bytes()).is_err());
        }
    }

    #[test]
    fn automation_avd_metadata_manifest_unfolds_main_section_only() {
        assert_eq!(class_path(b"Manifest-Version: 1.0\r\nClass-Path: \r\n lib/a.jar \r\n ../../shared/b.jar \r\n\r\nName: ignored\r\nClass-Path: https://ignored.invalid/\r\n").unwrap(),vec!["lib/a.jar","../../shared/b.jar"]);
        assert_eq!(
            class_path(b"Class-Path: very-long-\n name.jar\n").unwrap(),
            vec!["very-long-name.jar"]
        );
        assert!(class_path(b"Manifest-Version: 1.0\n\n").unwrap().is_empty());
    }

    #[test]
    fn automation_avd_metadata_manifest_rejects_escapes_and_ambiguity() {
        for value in [
            "file:/other.jar",
            "https://host/a.jar",
            "C:/a.jar",
            "/a.jar",
            "//host/a.jar",
            "a\\b.jar",
            "%2e%2e/other.jar",
            "a.jar?x",
            "a.jar#x",
            "a//b.jar",
            "./a.jar",
            "a.jar\tother.jar",
        ] {
            assert!(
                class_path(format!("Class-Path: {value}\n").as_bytes()).is_err(),
                "accepted {value}"
            );
        }
        assert!(class_path(b"Class-Path: a.jar\ncLaSs-PaTh: b.jar\n").is_err());
        assert!(class_path(b"Implementation-Version: 1\nImplementation-Version: 2\n").is_err());
        assert!(class_path(b" continuation\n").is_err());
        assert!(class_path(&vec![b'x'; MANIFEST_LIMIT + 1]).is_err());
    }
}
