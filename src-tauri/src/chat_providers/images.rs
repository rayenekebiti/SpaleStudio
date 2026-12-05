use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::Value;

pub(crate) const MAX_IMAGES: usize = 10;
const MAX_DECODED: usize = crate::chat_files::MAX_FILE as usize;
const MAX_ENCODED: usize = MAX_DECODED.div_ceil(3) * 4;
const TURN_BYTES: usize = 64 * 1024 * 1024;
pub(crate) const BUDGET_NOTE: &str = "Additional image previews were omitted: inline images are limited to 20 MiB per event and 64 MiB per turn.";

#[derive(Default)]
pub(crate) struct ImageBudget {
    used: std::cell::Cell<usize>,
    frame: std::cell::Cell<usize>,
    reported: std::cell::Cell<bool>,
}
impl ImageBudget {
    pub(crate) fn reset(&self) { self.used.set(0); self.frame.set(0); self.reported.set(false); }
    pub(crate) fn next_frame(&self) { self.frame.set(0); }
    pub(crate) fn retain(&self, images: &mut Vec<ReceivedImage>) -> bool {
        let mut omitted = false;
        images.retain(|image| {
            let ReceivedImage::Inline { bytes, .. } = image else { return true; };
            if bytes.len() > MAX_DECODED.saturating_sub(self.frame.get())
                || bytes.len() > TURN_BYTES.saturating_sub(self.used.get()) {
                omitted = true; return false;
            }
            self.frame.set(self.frame.get() + bytes.len());
            self.used.set(self.used.get() + bytes.len());
            true
        });
        if omitted && !self.reported.get() { self.reported.set(true); true } else { false }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub(crate) enum ReceivedImage {
    SavedPath(String),
    Inline { mime: &'static str, bytes: Vec<u8> },
}

fn base64_image(mime: &str, data: &str) -> Option<ReceivedImage> {
    if data.is_empty() || data.len() > MAX_ENCODED { return None; }
    let mime = match mime {
        "image/png" => "image/png", "image/jpeg" => "image/jpeg",
        "image/gif" => "image/gif", "image/webp" => "image/webp",
        "image/svg+xml" => "image/svg+xml", _ => return None,
    };
    let bytes = STANDARD.decode(data).ok()?;
    if bytes.len() > MAX_DECODED { return None; }
    let valid = match mime {
        "image/png" => bytes.starts_with(b"\x89PNG\r\n\x1a\n"),
        "image/jpeg" => bytes.starts_with(&[0xff, 0xd8, 0xff]),
        "image/gif" => bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a"),
        "image/webp" => bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP"),
        "image/svg+xml" => std::str::from_utf8(&bytes).ok().is_some_and(|s| {
            let s = s.trim_start_matches('\u{feff}').trim_start();
            s.starts_with("<svg") || (s.starts_with("<?xml") && s.contains("<svg"))
        }),
        _ => false,
    };
    valid.then_some(ReceivedImage::Inline { mime, bytes })
}

pub(crate) fn data_url(url: &str) -> Option<ReceivedImage> {
    if url.len() > MAX_ENCODED + 64 { return None; }
    let (mime, data) = url.strip_prefix("data:")?.split_once(";base64,")?;
    base64_image(mime, data)
}

pub(crate) fn generated_result(result: &str) -> Option<ReceivedImage> {
    if result.starts_with("data:") { return data_url(result); }
    if result.is_empty() || result.len() > MAX_ENCODED { return None; }
    let bytes = STANDARD.decode(result).ok()?;
    if bytes.len() > MAX_DECODED { return None; }
    let mime = if bytes.starts_with(b"\x89PNG\r\n\x1a\n") { "image/png" }
        else if bytes.starts_with(&[0xff,0xd8,0xff]) { "image/jpeg" }
        else if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") { "image/gif" }
        else if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP") { "image/webp" }
        else { return None };
    Some(ReceivedImage::Inline { mime, bytes })
}

pub(crate) fn claude_block(block: &Value) -> Option<ReceivedImage> {
    if block["type"] != "image" { return None; }
    let source = &block["source"];
    if source["type"] != "base64" { return None; }
    base64_image(source["media_type"].as_str()?, source["data"].as_str()?)
}

pub(crate) fn mcp_blocks(blocks: &Value) -> Vec<ReceivedImage> {
    collect(blocks, |b| {
        if b["type"] != "image" { return None; }
        base64_image(b["mimeType"].as_str()?, b["data"].as_str()?)
    })
}
pub(crate) fn claude_blocks(blocks: &Value) -> Vec<ReceivedImage> { collect(blocks, claude_block) }
pub(crate) fn dynamic_blocks(blocks: &Value) -> Vec<ReceivedImage> {
    collect(blocks, |b| {
        if b["type"] != "inputImage" { return None; }
        data_url(b["imageUrl"].as_str()?)
    })
}
pub(crate) fn function_blocks(blocks: &Value) -> Vec<ReceivedImage> {
    collect(blocks, |b| {
        if b["type"] != "input_image" { return None; }
        data_url(b["image_url"].as_str()?)
    })
}
fn collect(blocks: &Value, parse: impl Fn(&Value) -> Option<ReceivedImage>) -> Vec<ReceivedImage> {
    blocks.as_array().map(|b| b.iter().filter_map(parse).take(MAX_IMAGES).collect()).unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn provider_images_decode_large_data_with_exact_byte_limits() {
        let mut bytes = b"\x89PNG\r\n\x1a\n".to_vec();
        bytes.resize(MAX_DECODED, 0);
        let encoded = STANDARD.encode(&bytes);
        assert_eq!(encoded.len(), MAX_ENCODED);
        assert!(matches!(generated_result(&encoded), Some(ReceivedImage::Inline {bytes: decoded, ..}) if decoded == bytes));
        bytes.push(0);
        let encoded = STANDARD.encode(&bytes);
        assert_eq!(encoded.len(), MAX_ENCODED);
        assert!(generated_result(&encoded).is_none());
        assert!(base64_image("image/png", &encoded).is_none());
    }

    #[test]
    fn provider_images_bound_each_event_and_the_whole_turn_once() {
        let image = |n| ReceivedImage::Inline { mime: "image/png", bytes: vec![0; n] };
        let budget = ImageBudget::default();
        let mut images = vec![image(11*1024*1024), image(11*1024*1024)];
        assert!(budget.retain(&mut images));
        assert_eq!(images.len(), 1);
        budget.reset();
        for _ in 0..4 {
            budget.next_frame();
            let mut images = vec![image(16*1024*1024)];
            assert!(!budget.retain(&mut images)); assert_eq!(images.len(),1);
        }
        budget.next_frame();
        let mut images = vec![image(1), ReceivedImage::SavedPath("saved.png".into())];
        assert!(budget.retain(&mut images)); assert_eq!(images.len(),1);
        let mut images = vec![image(1)];
        assert!(!budget.retain(&mut images)); assert!(images.is_empty());
        budget.reset();
        let mut images = vec![image(1)];
        assert!(!budget.retain(&mut images)); assert_eq!(images.len(),1);
    }

    #[test]
    fn provider_images_accept_only_known_bounded_image_shapes() {
        let png = STANDARD.encode(b"\x89PNG\r\n\x1a\nimage");
        let url = format!("data:image/png;base64,{png}");
        assert!(data_url(&url).is_some());
        assert!(data_url("https://example.invalid/image.png").is_none());
        assert!(data_url("file:///private.png").is_none());
        assert!(data_url("data:text/html;base64,PHN2Zz4=").is_none());
        assert!(base64_image("image/png", &STANDARD.encode(b"not png")).is_none());
        assert!(base64_image("image/png", "%%%").is_none());
        assert!(base64_image("image/png", &"A".repeat(MAX_ENCODED+4)).is_none());
        assert!(generated_result(&png).is_some());
        assert!(generated_result("https://example.invalid/image.png").is_none());
        assert!(generated_result(&STANDARD.encode(b"arbitrary text")).is_none());
        assert!(generated_result(&"A".repeat(MAX_ENCODED+4)).is_none());
        assert!(claude_block(&json!({"type":"image","source":{"type":"url","url":url}})).is_none());
        assert!(claude_block(&json!({"type":"image","source":{"type":"base64","media_type":"image/png","data":png}})).is_some());
        let many = Value::Array((0..12).map(|_| json!({"type":"image","mimeType":"image/png","data":png})).collect());
        assert_eq!(mcp_blocks(&many).len(), MAX_IMAGES);
        assert_eq!(dynamic_blocks(&json!([{"type":"inputImage","imageUrl":url}])).len(),1);
        assert_eq!(function_blocks(&json!([{"type":"input_image","image_url":url}])).len(),1);
    }
}
