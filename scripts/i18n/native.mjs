const SQL = /^(SELECT|INSERT|CREATE|UPDATE|DELETE FROM|DELETE |PRAGMA|ALTER|DROP|BEGIN|WITH|REPLACE INTO|VACUUM|ATTACH)\b/;

export function rustStrings(source) {
  const out = [];
  const n = source.length;
  let i = 0;
  let line = 1;
  const advance = (to) => {
    while (i < to) {
      if (source[i] === '\n') line += 1;
      i += 1;
    }
  };
  while (i < n) {
    const c = source[i];
    if (c === '/' && source[i + 1] === '/') {
      let j = i;
      while (j < n && source[j] !== '\n') j += 1;
      advance(j);
      continue;
    }
    if (c === '/' && source[i + 1] === '*') {
      let depth = 1;
      let j = i + 2;
      while (j < n && depth) {
        if (source[j] === '/' && source[j + 1] === '*') { depth += 1; j += 2; }
        else if (source[j] === '*' && source[j + 1] === '/') { depth -= 1; j += 2; }
        else j += 1;
      }
      advance(j);
      continue;
    }
    if (c === 'r' && /["#]/.test(source[i + 1] ?? '') && !/[A-Za-z0-9_]/.test(source[i - 1] ?? ' ')) {
      let hashes = 0;
      let j = i + 1;
      while (source[j] === '#') { hashes += 1; j += 1; }
      if (source[j] === '"') {
        const end = `"${'#'.repeat(hashes)}`;
        const stop = source.indexOf(end, j + 1);
        out.push({ at: i, line, raw: true, text: source.slice(j + 1, stop) });
        advance(stop + end.length);
        continue;
      }
    }
    if (c === "'") {
      const m = /^'(?:\\(?:x[0-9a-fA-F]{2}|u\{[0-9a-fA-F]+\}|.)|[^\\'])'/u.exec(source.slice(i, i + 16));
      advance(m ? i + m[0].length : i + 1);
      continue;
    }
    if (c === '"') {
      let j = i + 1;
      let text = '';
      while (j < n && source[j] !== '"') {
        if (source[j] === '\\') {
          const x = source[j + 1];
          if (x === '\n' || x === '\r') {
            j += 2;
            while (/\s/.test(source[j])) j += 1;
            continue;
          }
          if (x === 'u') {
            const m = /^\{([0-9a-fA-F_]+)\}/.exec(source.slice(j + 2, j + 14));
            if (m) { text += String.fromCodePoint(parseInt(m[1].replace(/_/g, ''), 16)); j += 2 + m[0].length; continue; }
          }
          text += x === 'n' ? '\n' : x === 't' ? '\t' : x === 'r' ? '\r' : x === '0' ? '\0' : x;
          j += 2;
        } else {
          text += source[j];
          j += 1;
        }
      }
      out.push({ at: i, line, raw: false, text });
      advance(j + 1);
      continue;
    }
    advance(i + 1);
  }
  return out;
}

export function testModuleStart(source) {
  const at = source.search(/#\[cfg\((all\()?test[^\]]*\]\s*(?:#\[[^\]]*\]\s*)*(?:pub(?:\([a-z]+\))?\s+)?mod\s/);
  return at < 0 ? source.length : at;
}

export function formatToMessage(text) {
  let index = 0;
  let out = '';
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (c === '{' && text[i + 1] === '{') { out += '{'; i += 1; continue; }
    if (c === '}' && text[i + 1] === '}') { out += '}'; i += 1; continue; }
    if (c === '{') {
      const end = text.indexOf('}', i);
      if (end < 0) { out += c; continue; }
      out += `{${index}}`;
      index += 1;
      i = end;
      continue;
    }
    out += c;
  }
  return { text: out, args: index };
}

const SENTENCE = /^["'“‘({\[]?(\{\d+\}\s*)?[A-Z{][A-Za-z'’0-9{}-]*[ ,:]\s*\S*[a-z]/;

export function nativeCandidates(source) {
  const limit = testModuleStart(source);
  const out = [];
  for (const s of rustStrings(source)) {
    if (s.raw || s.at >= limit) continue;
    const before = source.slice(Math.max(0, s.at - 160), s.at);
    if (/(logline|println!|eprintln!|panic!|expect|unreachable!|assert!|assert_eq!|debug!|warn!|info!|trace!|log)\(\s*(&?format!\(\s*)?$/.test(before)) continue;
    const macro = /format!\(\s*$/.test(before);
    const message = macro || /\{[a-z_0-9:.?]*\}/.test(s.text) ? formatToMessage(s.text) : { text: s.text, args: 0 };
    const text = message.text.trim();
    if (text.length < 9 || text.length > 700) continue;
    if (!SENTENCE.test(text) || SQL.test(text)) continue;
    if (/[{};]\s*$/.test(text) && /:/.test(text) && !/[.!?]/.test(text)) continue;
    if (!/[a-z]{3,}.*\s.*[a-z]{2,}/i.test(text)) continue;
    const call = /([A-Za-z_][A-Za-z0-9_:]*!?)\(\s*(?:&?format!\(\s*)?$/.exec(before);
    const key = /"([A-Za-z_]+)"\s*:\s*(?:format!\(\s*)?$/.exec(before);
    out.push({ text, template: message.args > 0, line: s.line, context: key ? `prop ${key[1]}` : call ? `${call[1]}()` : macro ? 'format!' : 'literal' });
  }
  return out;
}
