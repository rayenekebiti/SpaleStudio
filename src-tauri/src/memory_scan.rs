use std::io::{BufRead, BufReader, Read, Seek, SeekFrom};
use std::path::Path;

const MAX_TITLE_BYTES: usize = 16 * 1024;
const MAX_LINK_BYTES: usize = 16 * 1024;
const PREVIEW_LINE_BYTES: usize = 8192;

pub(super) struct Metadata {
    pub title: String,
    pub preview: String,
    pub words: usize,
    pub links: Vec<String>,
    pub partial: bool,
}

fn line(reader: &mut impl BufRead) -> std::io::Result<(Vec<u8>, usize)> {
    let mut head = Vec::new();
    let mut length = 0;
    loop {
        let bytes = reader.fill_buf()?;
        if bytes.is_empty() {
            break;
        }
        let take = bytes
            .iter()
            .position(|byte| *byte == b'\n')
            .map(|n| n + 1)
            .unwrap_or(bytes.len());
        let keep = take.min(MAX_TITLE_BYTES.saturating_sub(head.len()));
        head.extend_from_slice(&bytes[..keep]);
        let ended = bytes[take - 1] == b'\n';
        length += take;
        reader.consume(take);
        if ended {
            break;
        }
    }
    Ok((head, length))
}

fn front(reader: &mut (impl BufRead + Seek), path: &Path) -> std::io::Result<(String, u64, bool)> {
    let fallback = || {
        path.file_stem()
            .map(|name| name.to_string_lossy().into_owned())
            .unwrap_or_else(|| "Untitled".into())
    };
    let (first, n) = line(reader)?;
    let first_text = String::from_utf8_lossy(&first);
    let trimmed = first_text.trim_start_matches('\u{feff}');
    let bom_bytes = first_text.len() - trimmed.len();
    if n > first.len() || !super::is_fence(trimmed.strip_suffix('\n').unwrap_or(trimmed)) {
        return Ok((fallback(), bom_bytes as u64, false));
    }
    let mut offset = n as u64;
    let mut title = None;
    let mut budget = super::FRONT_MAX_BYTES;
    let mut extras = 0usize;
    let mut parse = true;
    let mut partial = false;
    loop {
        let (head, n) = line(reader)?;
        if n == 0 {
            return Ok((fallback(), bom_bytes as u64, false));
        }
        offset += n as u64;
        let text = String::from_utf8_lossy(&head);
        let text = text
            .strip_suffix('\n')
            .unwrap_or(&text)
            .trim_end_matches('\r');
        if n == head.len() && super::is_fence(text) {
            return Ok((title.unwrap_or_else(fallback), offset, partial));
        }
        if !parse {
            continue;
        }
        if text.starts_with("title:") {
            if title.is_none() {
                let value = text.trim_start_matches("title:").trim();
                if !value.is_empty() {
                    title = Some(value.to_string());
                    partial |= n > head.len();
                }
            }
            continue;
        }
        if text.trim().is_empty() && extras == 0 {
            continue;
        }
        if extras >= super::FRONT_MAX_LINES || text.len() + 1 > budget || n > head.len() {
            parse = false;
            continue;
        }
        budget -= text.len() + 1;
        extras += 1;
    }
}

#[derive(Default)]
struct Body {
    words: usize,
    in_word: bool,
    first_nonempty: bool,
    heading: bool,
    line_text: String,
    preview: Option<String>,
    opening: bool,
    inside: bool,
    closing: bool,
    alias: bool,
    target: String,
    oversized: bool,
    links: Vec<String>,
    seen: std::collections::HashSet<String>,
    link_bytes: usize,
    partial: bool,
}
impl Body {
    fn finish_line(&mut self) {
        if self.preview.is_none() && self.first_nonempty && !self.heading {
            self.preview = Some(super::preview(&self.line_text));
        }
        self.first_nonempty = false;
        self.heading = false;
        self.line_text.clear();
    }
    fn push(&mut self, c: char, link_budget: usize) {
        if c.is_whitespace() {
            self.in_word = false;
        } else if !self.in_word {
            self.words += 1;
            self.in_word = true;
        }
        if self.preview.is_none() {
            if c == '\n' {
                self.finish_line();
            } else {
                if !self.first_nonempty && !c.is_whitespace() {
                    self.first_nonempty = true;
                    self.heading = c == '#';
                }
                if self.first_nonempty && !self.heading {
                    if self.line_text.len() + c.len_utf8() <= PREVIEW_LINE_BYTES {
                        self.line_text.push(c);
                    } else {
                        self.partial = true;
                    }
                }
            }
        }
        if !self.inside {
            if c == '[' {
                if self.opening {
                    self.inside = true;
                    self.opening = false;
                    self.target.clear();
                    self.closing = false;
                    self.alias = false;
                    self.oversized = false;
                } else {
                    self.opening = true;
                }
            } else {
                self.opening = false;
            }
            return;
        }
        if c == '\n' {
            self.inside = false;
            self.closing = false;
            self.target.clear();
            return;
        }
        if c == ']' {
            if self.closing {
                self.inside = false;
                self.closing = false;
                let target = self.target.trim();
                if !self.oversized
                    && !target.is_empty()
                    && !self.seen.contains(&target.to_ascii_lowercase())
                {
                    if self.link_bytes + target.len() <= link_budget {
                        self.link_bytes += target.len();
                        self.seen.insert(target.to_ascii_lowercase());
                        self.links.push(target.to_string());
                    } else {
                        self.partial = true;
                    }
                }
                self.target.clear();
            } else {
                self.closing = true;
            }
            return;
        }
        if self.closing {
            self.target_char(']');
            self.closing = false;
        }
        if c == '|' {
            self.alias = true;
        } else {
            self.target_char(c);
        }
    }
    fn target_char(&mut self, c: char) {
        if self.alias || self.oversized {
            return;
        }
        if self.target.len() + c.len_utf8() > MAX_LINK_BYTES {
            self.oversized = true;
            self.partial = true;
            self.target.clear();
        } else {
            self.target.push(c);
        }
    }
}

pub(super) fn metadata(path: &Path, link_budget: usize) -> Option<Metadata> {
    let file = std::fs::File::open(path).ok()?;
    let mut reader = BufReader::with_capacity(8192, file);
    let (title, body_at, partial) = front(&mut reader, path).ok()?;
    reader.seek(SeekFrom::Start(body_at)).ok()?;
    let mut body = Body::default();
    body.partial = partial;
    let mut buffer = [0u8; 8196];
    let mut carry = 0usize;
    loop {
        let read = reader.read(&mut buffer[carry..8192]).ok()?;
        let len = carry + read;
        if len == 0 {
            break;
        }
        let valid = match std::str::from_utf8(&buffer[..len]) {
            Ok(text) => text.len(),
            Err(error) if error.error_len().is_none() && read > 0 => error.valid_up_to(),
            Err(_) => return None,
        };
        for c in std::str::from_utf8(&buffer[..valid]).ok()?.chars() {
            body.push(c, link_budget);
        }
        carry = len - valid;
        buffer.copy_within(valid..len, 0);
        if read == 0 {
            break;
        }
    }
    if body.preview.is_none() {
        body.finish_line();
    }
    Some(Metadata {
        title,
        preview: body.preview.unwrap_or_default(),
        words: body.words,
        links: body.links,
        partial: body.partial,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn streamed_metadata_matches_existing_parser_at_utf8_and_link_boundaries() {
        let path =
            std::env::temp_dir().join(format!("spale-stream-note-{}.md", std::process::id()));
        let body = format!(
            "# Heading\n\n{}[[Šema|label]] [[Šema]] [[ B ]]\n{}\n[[No close\ntext",
            "a ".repeat(4087),
            "slovo ".repeat(4000)
        );
        let raw = format!("---\ntitle: Unicode title\nauthor: person\n---\n\n{body}");
        std::fs::write(&path, &raw).unwrap();
        let meta = metadata(&path, 1024 * 1024).unwrap();
        let parsed = super::super::split_front(&raw, &path);
        assert_eq!(meta.title, parsed.title);
        assert_eq!(meta.words, super::super::word_count(&parsed.body));
        assert_eq!(meta.links, super::super::outgoing_links(&parsed.body));
        assert_eq!(meta.preview, super::super::preview(&parsed.body));
        let _ = std::fs::remove_file(path);
    }
    #[test]
    fn unclosed_front_and_large_derived_link_are_safe_and_explicit() {
        let path =
            std::env::temp_dir().join(format!("spale-stream-note-large-{}.md", std::process::id()));
        let raw = format!(
            "---\ntitle: not really front matter\n{} [[{}]] [[Small]]",
            "x".repeat(2 * 1024 * 1024),
            "long".repeat(8192)
        );
        std::fs::write(&path, &raw).unwrap();
        let meta = metadata(&path, 1024).unwrap();
        assert_eq!(meta.words, super::super::word_count(&raw));
        assert!(meta.partial);
        assert_eq!(meta.links, vec!["Small"]);
        assert!(meta.title.starts_with("spale-stream-note-large"));
        assert_eq!(std::fs::metadata(&path).unwrap().len(), raw.len() as u64);
        let _ = std::fs::remove_file(path);
    }
}
