#[path = "automation_android_avds_create_metadata.rs"]
mod bounded_xml;
use quick_xml::{events::Event, Reader};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet};
type Result<T> = std::result::Result<T, String>;
const MAX_ARCHIVE: u64 = 16 * 1024 * 1024 * 1024;
const MAX_LICENCE: usize = 512 * 1024;
const MAX_OUTPUT: usize = 32 * 1024 * 1024;
fn fail(s: &str) -> String {
    format!("Unsupported Android repository metadata: {s}")
}
fn schema(s: &str, prefix: &str) -> bool {
    s.strip_prefix(prefix).is_some_and(|v| {
        !v.is_empty()
            && v.len() <= 2
            && v.bytes().all(|b| b.is_ascii_digit())
            && v.parse::<u8>().is_ok_and(|n| n > 0)
    })
}

struct Document {
    nodes: Vec<bounded_xml::Node>,
    children: Vec<Vec<usize>>,
    spans: Vec<(usize, usize)>,
}
impl Document {
    fn new(xml: &[u8], source: &str) -> Result<Self> {
        let nodes = bounded_xml::xml_nodes(xml)?;
        let root = &nodes[0];
        let common = root.local == "repository"
            && schema(
                &root.namespace,
                "http://schemas.android.com/repository/android/common/",
            );
        let specific = if source == "sdk" {
            root.local == "sdk-repository"
                && schema(
                    &root.namespace,
                    "http://schemas.android.com/sdk/android/repo/repository2/",
                )
        } else {
            root.local == "sdk-sys-img"
                && schema(
                    &root.namespace,
                    "http://schemas.android.com/sdk/android/repo/sys-img2/",
                )
        };
        if !(common || specific) || !root.text.trim().is_empty() {
            return Err(fail("unexpected repository root"));
        }
        let mut children = vec![Vec::new(); nodes.len()];
        for (index, node) in nodes.iter().enumerate() {
            if matches!(
                node.local.as_str(),
                "remotePackage" | "localPackage" | "license" | "channel"
            ) && node.parent != Some(0)
            {
                return Err(fail("repository definitions must be direct root children"));
            }
            if let Some(parent) = node.parent {
                children[parent].push(index);
            }
        }
        let mut reader = Reader::from_reader(xml);
        let mut spans = Vec::new();
        let mut stack = Vec::new();
        loop {
            let start = reader.buffer_position() as usize;
            match reader.read_event().map_err(|_| fail("invalid XML span"))? {
                Event::Start(_) => {
                    stack.push(spans.len());
                    spans.push((start, 0));
                }
                Event::Empty(_) => spans.push((start, reader.buffer_position() as usize)),
                Event::End(_) => {
                    let index: usize = stack.pop().ok_or_else(|| fail("invalid XML span scope"))?;
                    spans[index].1 = reader.buffer_position() as usize;
                }
                Event::Eof => break,
                _ => {}
            }
        }
        if spans.len() != nodes.len() || !stack.is_empty() {
            return Err(fail("incomplete XML spans"));
        }
        Ok(Self {
            nodes,
            children,
            spans,
        })
    }
    fn structural(&self, i: usize) -> Result<()> {
        let ns = &self.nodes[i].namespace;
        if ns.is_empty()
            || ns == &self.nodes[0].namespace
            || schema(ns, "http://schemas.android.com/repository/android/common/")
        {
            Ok(())
        } else {
            Err(fail("foreign namespace in repository field"))
        }
    }
    fn matching(&self, parent: usize, name: &str) -> Result<Vec<usize>> {
        let mut out = Vec::new();
        for &i in &self.children[parent] {
            if self.nodes[i].local == name {
                self.structural(i)?;
                out.push(i);
            }
        }
        Ok(out)
    }
    fn one(&self, parent: usize, name: &str) -> Result<Option<usize>> {
        let fields = self.matching(parent, name)?;
        if fields.len() > 1 {
            return Err(fail("duplicate repository field"));
        }
        Ok(fields.first().copied())
    }
    fn required(&self, parent: usize, name: &str) -> Result<usize> {
        self.one(parent, name)?
            .ok_or_else(|| fail("required repository field missing"))
    }
    fn leaf(&self, i: usize, limit: usize) -> Result<&str> {
        self.structural(i)?;
        let node = &self.nodes[i];
        if node.children != 0 || node.text.len() > limit {
            return Err(fail("oversized or nested repository scalar"));
        }
        Ok(&node.text)
    }
    fn text(&self, parent: usize, name: &str, limit: usize) -> Result<Option<&str>> {
        self.one(parent, name)?
            .map(|i| self.leaf(i, limit).map(str::trim))
            .transpose()
    }
    fn attribute(&self, i: usize, name: &str, limit: usize) -> Result<&str> {
        let v = self.nodes[i]
            .attributes
            .get(name)
            .ok_or_else(|| fail("required repository attribute missing"))?;
        if v.is_empty() || v.len() > limit || v.trim() != v || v.chars().any(char::is_control) {
            return Err(fail("invalid repository attribute"));
        }
        Ok(v)
    }
    fn container(&self, i: usize, allowed: &[&str]) -> Result<()> {
        self.structural(i)?;
        if !self.nodes[i].text.trim().is_empty()
            || self.children[i]
                .iter()
                .any(|j| !allowed.contains(&self.nodes[*j].local.as_str()))
        {
            return Err(fail("unexpected repository container field"));
        }
        for &j in &self.children[i] {
            self.structural(j)?;
        }
        Ok(())
    }
    fn subtree(&self, xml: &[u8], package: usize, index: usize) -> Result<String> {
        let (start, end) = self.spans[index];
        let raw =
            std::str::from_utf8(&xml[start..end]).map_err(|_| fail("invalid subtree UTF-8"))?;
        let mut reader = Reader::from_reader(raw.as_bytes());
        if !matches!(
            reader.read_event().map_err(|_| fail("invalid subtree"))?,
            Event::Start(_) | Event::Empty(_)
        ) {
            return Err(fail("invalid subtree start"));
        }
        let mut insert = reader.buffer_position() as usize - 1;
        if raw.as_bytes()[insert - 1] == b'/' {
            insert -= 1;
        }
        let mut bindings = BTreeMap::new();
        for i in [0, package] {
            for (key, value) in &self.nodes[i].attributes {
                if key == "xmlns" || key.starts_with("xmlns:") {
                    bindings.insert(key.clone(), value.clone());
                }
            }
        }
        for key in self.nodes[index].attributes.keys() {
            bindings.remove(key);
        }
        let declarations: String = bindings
            .into_iter()
            .map(|(k, v)| format!(" {k}=\"{}\"", escape(&v)))
            .collect();
        Ok(format!(
            "{}{}{}",
            &raw[..insert],
            declarations,
            &raw[insert..]
        ))
    }
}

fn decimal(v: &str) -> Result<u32> {
    if v.is_empty()
        || v.len() > 10
        || (v.len() > 1 && v.starts_with('0'))
        || !v.bytes().all(|b| b.is_ascii_digit())
    {
        return Err(fail("invalid numeric revision"));
    }
    v.parse().map_err(|_| fail("revision overflow"))
}
fn version(v: &str) -> bool {
    let parts: Vec<_> = v.split('.').collect();
    (1..=3).contains(&parts.len()) && parts.iter().all(|p| decimal(p).is_ok())
}
fn component(v: &str) -> bool {
    !v.is_empty()
        && v.len() <= 128
        && !matches!(v, "." | "..")
        && !v.ends_with('.')
        && v.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
}
fn package_id(v: &str) -> bool {
    if v.len() > 512 {
        return false;
    }
    let p: Vec<_> = v.split(';').collect();
    if !p.iter().all(|s| component(s)) {
        return false;
    }
    match p.as_slice() {
        ["platform-tools" | "emulator"] => true,
        ["cmdline-tools" | "build-tools", v] => version(v),
        ["platforms", api] => api
            .strip_prefix("android-")
            .is_some_and(|n| decimal(n).is_ok_and(|n| n > 0)),
        ["extras", "google", "usb_driver"] => true,
        ["system-images", api, _, abi] => {
            api.strip_prefix("android-").is_some_and(version)
                && matches!(*abi, "x86" | "x86_64" | "arm64-v8a" | "armeabi-v7a")
        }
        _ => false,
    }
}
fn revision(d: &Document, i: usize) -> Result<(String, bool)> {
    d.container(i, &["major", "minor", "micro", "preview"])?;
    let major = decimal(
        d.text(i, "major", 10)?
            .ok_or_else(|| fail("revision major missing"))?,
    )?;
    let minor = decimal(d.text(i, "minor", 10)?.unwrap_or("0"))?;
    let micro = decimal(d.text(i, "micro", 10)?.unwrap_or("0"))?;
    let preview = decimal(d.text(i, "preview", 10)?.unwrap_or("0"))?;
    Ok((format!("{major}.{minor}.{micro}"), preview != 0))
}
fn reference(d: &Document, i: usize) -> Result<&str> {
    if d.nodes[i].children != 0 || !d.nodes[i].text.trim().is_empty() {
        return Err(fail("invalid repository reference"));
    }
    let id = d.attribute(i, "ref", 128)?;
    if !component(id) {
        return Err(fail("invalid reference ID"));
    }
    Ok(id)
}
fn archive_url(value: &str, base: &str) -> Result<String> {
    let relative = value.strip_prefix(base).unwrap_or(value);
    if relative.is_empty()
        || relative.len() > 1024
        || !relative.ends_with(".zip")
        || !relative
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._-/".contains(&b))
    {
        return Err(fail(
            "archive URL must remain a safe ZIP path within the fixed vendor source",
        ));
    }
    for part in relative.split('/') {
        let stem = part.split('.').next().unwrap_or("").to_ascii_uppercase();
        if !component(part)
            || matches!(
                stem.as_str(),
                "CON"
                    | "PRN"
                    | "AUX"
                    | "NUL"
                    | "COM1"
                    | "COM2"
                    | "COM3"
                    | "COM4"
                    | "COM5"
                    | "COM6"
                    | "COM7"
                    | "COM8"
                    | "COM9"
                    | "LPT1"
                    | "LPT2"
                    | "LPT3"
                    | "LPT4"
                    | "LPT5"
                    | "LPT6"
                    | "LPT7"
                    | "LPT8"
                    | "LPT9"
            )
        {
            return Err(fail("archive URL contains an alias or traversal"));
        }
    }
    Ok(format!("{base}{relative}"))
}
fn compatible(d: &Document, i: usize) -> Result<bool> {
    if d.text(i, "host-os", 32)?.is_some_and(|os| os != "windows") {
        return Ok(false);
    }
    if let Some(bits) = d.text(i, "host-bits", 8)? {
        if !matches!(bits, "32" | "64") {
            return Err(fail("unknown host bitness"));
        }
        if bits
            != if cfg!(target_pointer_width = "64") {
                "64"
            } else {
                "32"
            }
        {
            return Ok(false);
        }
    }
    if let Some(arch) = d.text(i, "host-arch", 32)? {
        let matches = match std::env::consts::ARCH {
            "x86_64" => matches!(arch, "x86_64" | "x64"),
            "aarch64" => matches!(arch, "aarch64" | "arm64"),
            "x86" => arch == "x86",
            _ => false,
        };
        if !matches {
            return Ok(false);
        }
    }
    Ok(true)
}
fn selected_archive(d: &Document, package: usize, base: &str) -> Result<Option<Value>> {
    let container = d.required(package, "archives")?;
    d.container(container, &["archive"])?;
    let archives = d.matching(container, "archive")?;
    if archives.len() > 32 {
        return Err(fail("too many archive variants"));
    }
    let mut out = None;
    for archive in archives {
        d.container(
            archive,
            &["host-os", "host-bits", "host-arch", "complete", "patches"],
        )?;
        if !compatible(d, archive)? {
            continue;
        }
        if out.is_some() {
            return Err(fail("ambiguous Windows archive"));
        }
        let complete = d.required(archive, "complete")?;
        d.container(complete, &["size", "checksum", "url"])?;
        let raw_size = d
            .text(complete, "size", 20)?
            .ok_or_else(|| fail("archive size missing"))?;
        if raw_size.is_empty() || !raw_size.bytes().all(|b| b.is_ascii_digit()) {
            return Err(fail("invalid archive size"));
        }
        let size = raw_size
            .parse::<u64>()
            .ok()
            .filter(|n| *n > 0 && *n <= MAX_ARCHIVE)
            .ok_or_else(|| fail("archive size exceeds bound"))?;
        let checksum = d.required(complete, "checksum")?;
        let algorithm = d.attribute(checksum, "type", 16)?;
        let digest = d.leaf(checksum, 64)?.trim();
        let length = match algorithm {
            "sha1" => 40,
            "sha256" => 64,
            _ => return Err(fail("unsupported checksum algorithm")),
        };
        if digest.len() != length || !digest.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err(fail("malformed archive checksum"));
        }
        let url = archive_url(
            d.text(complete, "url", 2048)?
                .ok_or_else(|| fail("archive URL missing"))?,
            base,
        )?;
        out = Some(
            json!({"url":url,"size":size,"checksum":{"algorithm":algorithm,"value":digest.to_ascii_lowercase()}}),
        );
    }
    Ok(out)
}
fn escape(value: &str) -> String {
    let mut out = String::new();
    for c in value.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            '\r' => out.push_str("&#13;"),
            _ => out.push(c),
        }
    }
    out
}
fn validate_details(d: &Document, package: usize, id: &str) -> Result<()> {
    let detail = d.required(package, "type-details")?;
    let mut bindings = BTreeMap::new();
    for i in [0, package, detail] {
        for (key, value) in &d.nodes[i].attributes {
            if key == "xmlns" || key.starts_with("xmlns:") {
                bindings.insert(key.as_str(), value.as_str());
            }
        }
    }
    let mut types = Vec::new();
    for (key, value) in &d.nodes[detail].attributes {
        if key == "xmlns" || key.starts_with("xmlns:") {
            continue;
        }
        let (prefix, local) = key
            .split_once(':')
            .ok_or_else(|| fail("unsupported type-details attribute"))?;
        if local != "type"
            || bindings.get(format!("xmlns:{prefix}").as_str())
                != Some(&"http://www.w3.org/2001/XMLSchema-instance")
        {
            return Err(fail("unsupported type-details attribute"));
        }
        types.push(value.as_str());
    }
    if types.len() != 1 {
        return Err(fail(
            "exactly one explicit package details type is required",
        ));
    }
    let (prefix, name) = types[0]
        .split_once(':')
        .ok_or_else(|| fail("qualified package details type required"))?;
    let namespace = bindings
        .get(format!("xmlns:{prefix}").as_str())
        .ok_or_else(|| fail("unbound package details type"))?;
    let valid = if id.starts_with("system-images;") {
        name == "sysImgDetailsType"
            && schema(
                namespace,
                "http://schemas.android.com/sdk/android/repo/sys-img2/",
            )
    } else if id.starts_with("platforms;") {
        name == "platformDetailsType"
            && schema(
                namespace,
                "http://schemas.android.com/sdk/android/repo/repository2/",
            )
    } else {
        name == "genericDetailsType"
            && schema(
                namespace,
                "http://schemas.android.com/repository/android/generic/",
            )
            && d.nodes[detail].children == 0
            && d.nodes[detail].text.trim().is_empty()
    };
    if !valid {
        return Err(fail("package details type disagrees with package family"));
    }
    Ok(())
}
fn local_xml(
    d: &Document,
    xml: &[u8],
    package: usize,
    id: &str,
    release: &str,
    label: &str,
    licence: &Value,
) -> Result<String> {
    validate_details(d, package, id)?;
    let details = d.required(package, "type-details")?;
    let details = d.subtree(xml, package, details)?;
    let dependencies = d
        .one(package, "dependencies")?
        .map(|i| d.subtree(xml, package, i))
        .transpose()?
        .unwrap_or_default();
    let parts: Vec<_> = release.split('.').collect();
    Ok(format!("<?xml version=\"1.0\" encoding=\"UTF-8\"?><spale:repository xmlns:spale=\"http://schemas.android.com/repository/android/common/02\"><license id=\"{}\" type=\"text\">{}</license><localPackage path=\"{}\">{}<revision><major>{}</major><minor>{}</minor><micro>{}</micro></revision><display-name>{}</display-name><uses-license ref=\"{}\"/>{}</localPackage></spale:repository>", escape(licence["id"].as_str().unwrap()), escape(licence["text"].as_str().unwrap()), escape(id), details, parts[0], parts[1], parts[2], escape(label), escape(licence["id"].as_str().unwrap()), dependencies))
}

pub(super) fn parse(xml: &[u8], source: &str) -> Result<Vec<Value>> {
    let base = match source {
        "sdk" => "https://dl.google.com/android/repository/".to_owned(),
        "google_apis" | "google_apis_playstore" | "android" => {
            format!("https://dl.google.com/android/repository/sys-img/{source}/")
        }
        _ => return Err(fail("unknown fixed repository source")),
    };
    let d = Document::new(xml, source)?;
    if !d.matching(0, "localPackage")?.is_empty() {
        return Err(fail("remote catalogue contains local packages"));
    }
    let mut licences = BTreeMap::new();
    for i in d.matching(0, "license")? {
        if licences.len() >= 128 {
            return Err(fail("too many licences"));
        }
        let id = d.attribute(i, "id", 128)?;
        if !component(id) {
            return Err(fail("invalid licence ID"));
        }
        if d.nodes[i]
            .attributes
            .get("type")
            .is_some_and(|v| v != "text")
        {
            return Err(fail("unsupported licence type"));
        }
        let text = d.leaf(i, MAX_LICENCE)?;
        if text.trim().is_empty() {
            return Err(fail("empty licence text"));
        }
        let digest: String = Sha256::digest(text.as_bytes())
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect();
        if licences
            .insert(id.to_owned(), json!({"id":id,"text":text,"sha256":digest}))
            .is_some()
        {
            return Err(fail("duplicate licence identity"));
        }
    }
    let mut channels = BTreeMap::new();
    for i in d.matching(0, "channel")? {
        let id = d.attribute(i, "id", 128)?;
        let name = d.leaf(i, 64)?.trim();
        if !component(id) || channels.len() >= 16 || channels.insert(id.to_owned(), name).is_some()
        {
            return Err(fail("invalid or duplicate channel"));
        }
    }
    let mut rows = BTreeMap::new();
    let mut urls = BTreeSet::new();
    let mut output_bytes = 0usize;
    for package in d.matching(0, "remotePackage")? {
        let id = d.attribute(package, "path", 512)?;
        if !package_id(id) {
            continue;
        }
        d.container(
            package,
            &[
                "type-details",
                "revision",
                "display-name",
                "uses-license",
                "channelRef",
                "archives",
                "dependencies",
            ],
        )?;
        if (source == "sdk") == id.starts_with("system-images;") {
            return Err(fail("package family disagrees with source"));
        }
        if let Some(obsolete) = d.nodes[package].attributes.get("obsolete") {
            match obsolete.as_str() {
                "true" | "1" => continue,
                "false" | "0" => {}
                _ => return Err(fail("invalid obsolete flag")),
            }
        }
        let (release, preview) = revision(&d, d.required(package, "revision")?)?;
        if preview {
            continue;
        }
        if let Some(channel) = d.one(package, "channelRef")? {
            if channels
                .get(reference(&d, channel)?)
                .ok_or_else(|| fail("unresolved channel"))?
                != &"stable"
            {
                continue;
            }
        }
        let Some(archive) = selected_archive(&d, package, &base)? else {
            continue;
        };
        let licence = licences
            .get(reference(&d, d.required(package, "uses-license")?)?)
            .ok_or_else(|| fail("unresolved licence"))?;
        let label = d
            .text(package, "display-name", 512)?
            .ok_or_else(|| fail("display name missing"))?;
        if label.is_empty() || label.chars().any(char::is_control) {
            return Err(fail("invalid display name"));
        }
        let mut dependencies = BTreeMap::new();
        if let Some(container) = d.one(package, "dependencies")? {
            d.container(container, &["dependency"])?;
            for dependency in d.matching(container, "dependency")? {
                if dependencies.len() >= 64 {
                    return Err(fail("too many dependencies"));
                }
                d.container(dependency, &["min-revision"])?;
                let dep = d.attribute(dependency, "path", 512)?;
                if !package_id(dep) || dep == id {
                    return Err(fail("unsupported or direct cyclic dependency"));
                }
                let (minimum, preview) = match d.one(dependency, "min-revision")? {
                    Some(i) => revision(&d, i)?,
                    None => ("0.0.0".to_owned(), false),
                };
                if preview
                    || dependencies
                        .insert(dep.to_owned(), json!({"id":dep,"minRevision":minimum}))
                        .is_some()
                {
                    return Err(fail("preview or duplicate dependency"));
                }
            }
        }
        let local = local_xml(&d, xml, package, id, &release, label, licence)?;
        let identity = installed(local.as_bytes())?;
        if identity["id"] != id || identity["revision"] != release {
            return Err(fail("local package serialization disagrees"));
        }
        let key = format!("{id}@{release}");
        let row = json!({"key":key,"id":id,"revision":release,"label":label,"archive":archive,"dependencies":dependencies.into_values().collect::<Vec<_>>(),"licence":licence,"localPackageXml":local});
        output_bytes = output_bytes
            .checked_add(
                serde_json::to_vec(&row)
                    .map_err(|_| fail("metadata serialization failed"))?
                    .len(),
            )
            .ok_or_else(|| fail("catalogue size overflow"))?;
        if output_bytes > MAX_OUTPUT
            || rows.len() >= 2048
            || !urls.insert(row["archive"]["url"].as_str().unwrap().to_owned())
            || rows.insert(key, row).is_some()
        {
            return Err(fail(
                "duplicate package/archive identity or excessive catalogue",
            ));
        }
    }
    Ok(rows.into_values().collect())
}

pub(super) fn installed(xml: &[u8]) -> Result<Value> {
    let d = Document::new(xml, "sdk")?;
    if d.nodes[0].local != "repository" || !d.matching(0, "remotePackage")?.is_empty() {
        return Err(fail("local repository document required"));
    }
    let package = d.required(0, "localPackage")?;
    let id = d.attribute(package, "path", 512)?;
    if !package_id(id) {
        return Err(fail("unsupported installed package identity"));
    }
    let (release, preview) = revision(&d, d.required(package, "revision")?)?;
    if preview {
        return Err(fail("installed preview dependency is unsupported"));
    }
    Ok(json!({"id":id,"revision":release}))
}

#[cfg(test)]
mod tests {
    use super::*;
    fn archive(url: &str, host: &str) -> String {
        format!("<archive>{host}<complete><size>123</size><checksum type='sha1'>{}</checksum><url>{url}</url></complete></archive>", "a".repeat(40))
    }
    fn package(id: &str, release: u32, url: &str) -> String {
        format!("<remotePackage path='{id}'><type-details xsi:type='g:genericDetailsType'/><revision><major>{release}</major></revision><display-name>Fixture &amp; Tools</display-name><uses-license ref='lic'/><channelRef ref='channel-0'/><archives>{}</archives><dependencies><dependency path='platform-tools'><min-revision><major>34</major><minor>1</minor></min-revision></dependency></dependencies></remotePackage>", archive(url, "<host-os>windows</host-os>"))
    }
    fn document(packages: &str) -> String {
        format!("<?xml version='1.0'?><sdk:sdk-repository xmlns:sdk='http://schemas.android.com/sdk/android/repo/repository2/01' xmlns:g='http://schemas.android.com/repository/android/generic/01' xmlns:xsi='http://www.w3.org/2001/XMLSchema-instance'><license id='lic' type='text'> First &amp; second\n&#x41; </license><channel id='channel-0'>stable</channel><channel id='channel-1'>beta</channel>{packages}</sdk:sdk-repository>")
    }
    fn fixture() -> String {
        document(&package("emulator", 35, "emulator-win.zip"))
    }
    fn local(body: &str) -> String {
        format!("<r:repository xmlns:r='http://schemas.android.com/repository/android/common/02'>{body}</r:repository>")
    }

    #[test]
    fn automation_android_install_metadata_binds_release_archive_dependency_and_exact_licence() {
        let rows = parse(fixture().as_bytes(), "sdk").unwrap();
        assert_eq!(rows.len(), 1);
        let row = &rows[0];
        assert_eq!(row["key"], "emulator@35.0.0");
        assert_eq!(
            row["archive"]["url"],
            "https://dl.google.com/android/repository/emulator-win.zip"
        );
        assert_eq!(row["archive"]["checksum"]["algorithm"], "sha1");
        assert_eq!(
            row["dependencies"],
            json!([{"id":"platform-tools","minRevision":"34.1.0"}])
        );
        assert_eq!(row["licence"]["text"], " First & second\nA ");
        let digest: String = Sha256::digest(b" First & second\nA ")
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect();
        assert_eq!(row["licence"]["sha256"], digest);
        for (from, to, key) in [
            ("<major>35</major>", "<major>36</major>", "key"),
            (" First &amp; second", " Changed &amp; second", "licence"),
            ("<minor>1</minor>", "<minor>2</minor>", "dependencies"),
        ] {
            let changed = parse(fixture().replace(from, to).as_bytes(), "sdk").unwrap();
            assert_ne!(changed[0][key], row[key]);
        }
        let local = row["localPackageXml"].as_str().unwrap();
        assert_eq!(
            installed(local.as_bytes()).unwrap(),
            json!({"id":"emulator","revision":"35.0.0"})
        );
        let d = Document::new(local.as_bytes(), "sdk").unwrap();
        let licence = d.required(0, "license").unwrap();
        assert_eq!(
            d.leaf(licence, MAX_LICENCE).unwrap(),
            row["licence"]["text"].as_str().unwrap()
        );
    }

    #[test]
    fn automation_android_install_metadata_filters_preview_obsolete_channels_and_hosts() {
        for changed in [
            fixture().replace("<major>35</major>", "<major>35</major><preview>1</preview>"),
            fixture().replace("path='emulator'", "path='emulator' obsolete='true'"),
            fixture().replace("channelRef ref='channel-0'", "channelRef ref='channel-1'"),
            fixture().replace("<host-os>windows</host-os>", "<host-os>linux</host-os>"),
            fixture().replace("path='emulator'", "path='ndk;27.0.0'"),
        ] {
            assert!(parse(changed.as_bytes(), "sdk").unwrap().is_empty());
        }
        let different_host = fixture().replace(
            "</archives>",
            &format!(
                "{}</archives>",
                archive("emulator-linux.zip", "<host-os>linux</host-os>")
            ),
        );
        assert_eq!(parse(different_host.as_bytes(), "sdk").unwrap().len(), 1);
        let ambiguous = fixture().replace(
            "</archives>",
            &format!(
                "{}</archives>",
                archive("second-win.zip", "<host-os>windows</host-os>")
            ),
        );
        assert!(parse(ambiguous.as_bytes(), "sdk").is_err());
    }

    #[test]
    fn automation_android_install_metadata_confines_urls_and_preserves_typed_image_metadata() {
        for url in [
            "https://evil.invalid/a.zip",
            "http://dl.google.com/android/repository/a.zip",
            "https://user@dl.google.com/android/repository/a.zip",
            "https://dl.google.com/android/repository/../a.zip",
            "https://dl.google.com:443/android/repository/a.zip",
            "//host/a.zip",
            "/a.zip",
            "a%2ezip",
            "a.zip?q=1",
            "a.zip#part",
            "../a.zip",
            "a/./b.zip",
            "a//b.zip",
            "a\\b.zip",
            "a./b.zip",
            "CON/a.zip",
        ] {
            assert!(
                parse(fixture().replace("emulator-win.zip", url).as_bytes(), "sdk").is_err(),
                "accepted {url}"
            );
        }
        assert!(parse(fixture().as_bytes(), "https://other.invalid/").is_err());
        let absolute = fixture().replace(
            "emulator-win.zip",
            "https://dl.google.com/android/repository/emulator-win.zip",
        );
        assert_eq!(
            parse(absolute.as_bytes(), "sdk").unwrap()[0]["archive"],
            parse(fixture().as_bytes(), "sdk").unwrap()[0]["archive"]
        );
        let details = "<type-details xsi:type='i:sysImgDetailsType'><api-level>35</api-level><tag><id>google_apis</id><display>Google APIs</display></tag><abi>x86_64</abi></type-details>";
        let image = document(&package("system-images;android-35;google_apis;x86_64", 12, "image.zip"))
            .replace("sdk-repository", "sdk-sys-img").replace("repository2/01", "sys-img2/03")
            .replace("<remotePackage path=", "<remotePackage xmlns:i='http://schemas.android.com/sdk/android/repo/sys-img2/03' path=")
            .replace("<type-details xsi:type='g:genericDetailsType'/>", details)
            .replace("<host-os>windows</host-os>", "");
        let rows = parse(image.as_bytes(), "google_apis").unwrap();
        assert_eq!(
            rows[0]["archive"]["url"],
            "https://dl.google.com/android/repository/sys-img/google_apis/image.zip"
        );
        let local = rows[0]["localPackageXml"].as_str().unwrap();
        assert!(
            local.contains("xmlns:i=\"http://schemas.android.com/sdk/android/repo/sys-img2/03\"")
        );
        assert!(local.contains("<api-level>35</api-level><tag><id>google_apis</id>"));
        assert_eq!(
            installed(local.as_bytes()).unwrap()["id"],
            "system-images;android-35;google_apis;x86_64"
        );
        assert!(parse(image.as_bytes(), "sdk").is_err());
        let external = image.replace(
            "image.zip",
            "https://dl.google.com/android/repository/image.zip",
        );
        assert!(parse(external.as_bytes(), "google_apis").is_err());
    }

    #[test]
    fn automation_android_install_metadata_refuses_ambiguous_integrity_licences_and_dependencies() {
        for changed in [
            fixture().replace("ref='lic'", "ref='missing'"),
            fixture().replace("ref='channel-0'", "ref='unknown'"),
            fixture().replace("path='platform-tools'", "path='arbitrary;package'"),
            fixture().replace("<major>35</major>", "<major>35</major><major>36</major>"),
            fixture().replace("<size>123</size>", "<size>17179869185</size>"),
            fixture().replace("type='sha1'", "type='md5'"),
            fixture().replace("type='sha1'", ""),
            fixture().replace(&"a".repeat(40), "invalid"),
            fixture().replace(
                "</dependencies>",
                "<dependency path='platform-tools'/></dependencies>",
            ),
            fixture().replace(
                "</sdk:sdk-repository>",
                "<license id='lic'>different</license></sdk:sdk-repository>",
            ),
            fixture().replace("g:genericDetailsType", "missing:genericDetailsType"),
            document(&format!(
                "{}{}",
                package("emulator", 35, "a.zip"),
                package("emulator", 35, "b.zip")
            )),
        ] {
            assert!(parse(changed.as_bytes(), "sdk").is_err());
        }
        let sha256 = fixture()
            .replace("type='sha1'", "type='sha256'")
            .replace(&"a".repeat(40), &"b".repeat(64));
        assert_eq!(
            parse(sha256.as_bytes(), "sdk").unwrap()[0]["archive"]["checksum"]["algorithm"],
            "sha256"
        );
    }

    #[test]
    fn automation_android_install_metadata_rejects_xml_authority_and_oversized_licences() {
        for changed in [
            fixture().replace(
                "<?xml version='1.0'?>",
                "<!DOCTYPE x [<!ENTITY external SYSTEM 'file:///private'>]>",
            ),
            fixture().replace("Fixture &amp; Tools", "&external;"),
            fixture().replace("Fixture &amp; Tools", "<?do forbidden?>Fixture"),
            fixture()
                .replace("<revision>", "<evil:revision xmlns:evil='urn:foreign'>")
                .replace("</revision>", "</evil:revision>"),
            fixture().replace(" First &amp; second\n&#x41; ", &"x".repeat(MAX_LICENCE + 1)),
        ] {
            assert!(parse(changed.as_bytes(), "sdk").is_err());
        }
    }

    #[test]
    fn automation_android_install_metadata_reads_only_one_closed_stable_local_identity() {
        let package = "<localPackage path='platform-tools'><revision><major>35</major><minor>1</minor></revision></localPackage>";
        assert_eq!(
            installed(local(package).as_bytes()).unwrap(),
            json!({"id":"platform-tools","revision":"35.1.0"})
        );
        for body in [
            format!("{package}{package}"),
            package.replace("platform-tools", "ndk;27.0.0"),
            package.replace("<minor>1</minor>", "<preview>1</preview>"),
            format!("<wrapper>{package}</wrapper>"),
            package.replace("<major>35</major>", "<major>35</major><major>36</major>"),
        ] {
            assert!(installed(local(&body).as_bytes()).is_err());
        }
    }
}
