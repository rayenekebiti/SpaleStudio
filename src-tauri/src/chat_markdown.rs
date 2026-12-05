use std::collections::HashMap;

pub(super) fn local_paths(text: &str, limit: usize) -> Vec<String> {
    let mut paths = Vec::new();
    let mut fence: Option<(u8,usize)> = None;
    let mut prose = String::new();
    for line in text.lines() {
        let trimmed = line.trim_start();
        let marker = fence_marker(trimmed);
        if let Some((open,length)) = fence {
            if marker.is_some_and(|(ch,n)| ch==open && n>=length && trimmed[n..].trim().is_empty()) { fence=None; }
            prose.push('\n');
            continue;
        }
        if line.starts_with("    ") || line.starts_with('\t') { prose.push('\n'); continue; }
        if marker.is_some() { fence=marker; prose.push('\n'); continue; }
        prose.push_str(line); prose.push('\n');
    }
    let prose=without_code_spans(&prose);
    let mut definitions=HashMap::new();
    let mut body=String::new();
    let mut definition_block=true;
    for line in prose.lines() {
        let trimmed=line.trim_start();
        if trimmed.is_empty() {body.push('\n');definition_block=true;continue;}
        if let Some(rest)=trimmed.strip_prefix('[').filter(|_|definition_block) {
            if let Some((label,target))=rest.split_once("]:") {
                let label=reference_label(label);
                let wrapped=format!("{})",target.trim());
                if !label.trim().is_empty() && label.len()<=999 {
                    if let Some((path,end))=destination(&wrapped,0) {
                        if end==wrapped.len() && !path.is_empty() {
                            definitions.entry(label).or_insert(path);
                            body.push('\n');
                            continue;
                        }
                    }
                }
            }
        }
        body.push_str(line);body.push('\n');
        definition_block=false;
    }
    let bytes = body.as_bytes();
    let mut at = 0;
    while at < bytes.len() && paths.len() < limit {
        if bytes[at] == b'\\' { at = (at + 2).min(bytes.len()); continue; }
        if bytes[at] != b'[' { at += 1; continue; }
        let mut close = at+1;
        let mut depth = 1;
        while close < bytes.len() && depth > 0 {
            match bytes[close] {
                b'\\' => { close=(close+2).min(bytes.len()); continue; },
                b'[' => depth += 1, b']' => depth -= 1, _ => {},
            }
            close += 1;
        }
        if depth != 0 { at+=1;continue; }
        let label=&body[at+1..close-1];
        let found=if bytes.get(close)==Some(&b'(') {
            destination(&body,close+1)
        } else if bytes.get(close)==Some(&b'[') {
            body[close+1..].find(']').and_then(|offset| {
                let end=close+1+offset;
                let explicit=&body[close+1..end];
                let key=reference_label(if explicit.is_empty() {label} else {explicit});
                definitions.get(&key).map(|path|(path.clone(),end+1))
            })
        } else {
            definitions.get(&reference_label(label)).map(|path|(path.clone(),close))
        };
        if let Some((target,end))=found {
            let path=decode(&target);
            if local(&path) && !paths.contains(&path) {paths.push(path);}
            at=end;
        } else {at=close;}
    }
    paths
}

fn reference_label(label: &str) -> String {
    let mut normalized=String::new();let mut space=false;
    for ch in label.chars() {
        if ch.is_whitespace() {if !space {normalized.push(' ');}space=true;}
        else {normalized.extend(ch.to_lowercase());space=false;}
    }
    normalized
}
fn fence_marker(line: &str) -> Option<(u8,usize)> {
    let ch=*line.as_bytes().first()?;
    if ch!=b'`' && ch!=b'~' {return None;}
    let count=line.as_bytes().iter().take_while(|&&b|b==ch).count();
    (count>=3 && (ch!=b'`' || !line[count..].contains('`'))).then_some((ch,count))
}
fn without_code_spans(text: &str) -> String {
    let bytes=text.as_bytes();let mut masked=bytes.to_vec();let mut at=0;
    while at<bytes.len() {
        if bytes[at]==b'\\' {at=(at+2).min(bytes.len());continue;}
        if bytes[at]!=b'`' {at+=1;continue;}
        let run=bytes[at..].iter().take_while(|&&b|b==b'`').count();
        let mut seek=at+run;let mut end=None;
        while seek<bytes.len() {
            if bytes[seek]==b'\n' {
                let mut next=seek+1;
                while matches!(bytes.get(next),Some(b' ')|Some(b'\t')) {next+=1;}
                if bytes.get(next)==Some(&b'\n') {break;}
            }
            if bytes[seek]!=b'`' {seek+=1;continue;}
            let n=bytes[seek..].iter().take_while(|&&b|b==b'`').count();
            if n==run {end=Some(seek+n);break;}
            seek+=n;
        }
        if let Some(end)=end {
            for b in &mut masked[at..end] {if *b!=b'\n' {*b=b' ';}}
            let mut line_start=at;
            for index in at..end {
                if bytes[index]==b'\n' {line_start=index+1;}
                else if index==line_start {masked[index]=b'~';}
            }
            at=end;
        } else {at+=run;}
    }
    String::from_utf8(masked).expect("masking code spans preserves UTF-8")
}

fn destination(text: &str, mut at: usize) -> Option<(String,usize)> {
    let bytes=text.as_bytes();
    while bytes.get(at).is_some_and(u8::is_ascii_whitespace) {at+=1;}
    let angle=bytes.get(at)==Some(&b'<');
    if angle {at+=1;}
    let mut target=Vec::new();let mut nested=0;
    while let Some(&b)=bytes.get(at) {
        if target.len()>4096 || b==b'\n' || b==b'\r' {return None;}
        if b==b'\\' && bytes.get(at+1).is_some_and(|b| b.is_ascii_punctuation()) {
            target.push(bytes[at+1]);at+=2;continue;
        }
        if angle && b==b'>' {at+=1;break;}
        if !angle {
            if b==b')' && nested==0 {return Some((String::from_utf8(target).ok()?,at+1));}
            if b.is_ascii_whitespace() {break;}
            if b==b'(' {nested+=1;}
            if b==b')' {nested-=1;}
        }
        target.push(b);at+=1;
    }
    while bytes.get(at).is_some_and(u8::is_ascii_whitespace) {at+=1;}
    if let Some(&quote @ (b'\'' | b'"'))=bytes.get(at) {
        at+=1;
        while let Some(&b)=bytes.get(at) {
            at+=1;
            if b==b'\\' {at=(at+1).min(bytes.len());continue;}
            if b==quote {break;}
        }
        while bytes.get(at).is_some_and(u8::is_ascii_whitespace) {at+=1;}
    }
    if bytes.get(at)!=Some(&b')') {return None;}
    Some((String::from_utf8(target).ok()?,at+1))
}
fn decode(target: &str) -> String {
    let bytes=target.as_bytes();let mut decoded=Vec::with_capacity(bytes.len());let mut i=0;
    while i<bytes.len() {
        if bytes[i]==b'%' {
            let Some(pair)=bytes.get(i+1..i+3) else {return target.into()};
            let hex=|b:u8| (b as char).to_digit(16).map(|x|x as u8);
            let (Some(a),Some(b))=(hex(pair[0]),hex(pair[1])) else {return target.into()};
            decoded.push(a*16+b);i+=3;
        } else {decoded.push(bytes[i]);i+=1;}
    }
    String::from_utf8(decoded).unwrap_or_else(|_|target.into())
}
fn local(path: &str) -> bool {
    if path.is_empty() || path.len()>4096 || path.chars().any(char::is_control)
        || path.starts_with('#') || path.starts_with("//") || path.starts_with("\\\\") {return false;}
    if path.starts_with("file:///") {return true;}
    match path.find(':') {
        None => true,
        Some(1) => path.as_bytes()[0].is_ascii_alphabetic() && matches!(path.as_bytes().get(2),Some(b'/')|Some(b'\\')),
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn reference_links_and_images_resolve_used_definitions_only() {
        let text=r#"[Report][DOC] ![preview][image] [notes][] [shortcut]
[spaced label][Mixed   CASE] [duplicate] [unused-code]

[doc]: docs/report.pdf
[image]: <images/my picture.png> "preview"
[notes]: notes.txt
[shortcut]: shortcut.docx
[mixed case]: <folder/with spaces.csv>
[unused]: private.txt
[duplicate]: https://example.invalid/remote
[duplicate]: do-not-copy.txt
`[unused-code]: private-inline.txt`
"#;
        assert_eq!(local_paths(text,10),vec!["docs/report.pdf","images/my picture.png","notes.txt","shortcut.docx","folder/with spaces.csv"]);
    }
    #[test]
    fn reference_definitions_inside_code_never_resolve() {
        let text=r#"[fake] [also-fake] [indented] [multiline] [real]
````md
[fake]: private.txt
```
[also-fake]: private2.txt
````
    [indented]: private3.txt
`code
[multiline]: private4.txt
code`

[real]: kept.txt
``[real] ` still code``
"#;
        assert_eq!(local_paths(text,10),vec!["kept.txt"]);
        assert_eq!(local_paths("unmatched ` then [file](kept.txt)",10),vec!["kept.txt"]);
        assert!(local_paths("[literal]\n[literal]: private.txt",10).is_empty());
        assert!(local_paths("`code`\n[hidden]: private.txt\n\n[hidden]",10).is_empty());
        assert!(local_paths("[ spaced ]\n\n[spaced]: private.txt",10).is_empty());
    }

    #[test]
    fn only_explicit_local_markdown_targets_are_captured() {
        let text=r#"[report](docs/report.pdf) ![image](pic.png)
[spaced](<docs/my file.docx> "title") [encoded](docs/my%20file.docx)
[nested](chart(1).svg) [escaped](chart\(2\).svg)
[remote](https://example.invalid/a.png) [data](data:image/png;base64,abc)
[network](%5C%5Cserver%5Cprivate.png) [anchor](#hello)
`[inline](private.txt)`
```md
[fenced](private2.txt)
```
    [indented](private3.txt)
bare.txt <bare2.txt>
"#;
        assert_eq!(local_paths(text,10),vec!["docs/report.pdf","pic.png","docs/my file.docx","chart(1).svg","chart(2).svg"]);
        assert_eq!(local_paths("[a](a.txt) [b](b.txt) [c](c.txt)",2),vec!["a.txt","b.txt"]);
        assert!(local_paths("[unfinished](file.txt",10).is_empty());
    }
}
