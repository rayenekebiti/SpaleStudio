#!/usr/bin/env node

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', 'src');
const failures = [];

function styleLiterals(src) {
  const out = [];
  const decl = /const\s+\w*(?:stylesheet|styles?|css)\w*\s*(?::[^=]+)?=\s*`/gi;
  let m;
  while ((m = decl.exec(src)) !== null) {
    const start = m.index + m[0].length - 1;
    let i = start + 1;
    while (i < src.length && src[i] !== '`') {
      if (src[i] === '\\') i++;
      i++;
    }
    out.push({ start, body: src.slice(start + 1, i) });
    decl.lastIndex = i + 1;
  }
  return out;
}

function scan(file) {
  const src = fs.readFileSync(file, 'utf8');

  for (const lit of styleLiterals(src)) {
    if (!/\{[^}]*:[^}]*;/.test(lit.body)) continue;

    const opens = (lit.body.match(/\/\*/g) || []).length;
    const closes = (lit.body.match(/\*\//g) || []).length;
    if (opens !== closes) {
      const line = src.slice(0, lit.start).split('\n').length;
      failures.push(
        `${path.relative(ROOT, file)}:${line} — CSS literal has ${opens} "/*" but ${closes} "*/". ` +
          'A backtick inside a CSS comment ends the template literal early; remove it.',
      );
    }
  }
}

function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full);
    else if (/\.tsx?$/.test(entry.name)) scan(full);
  }
}

walk(ROOT);

if (failures.length) {
  console.error('check-style-literals: FAILED\n  ' + failures.join('\n  ') + '\n');
  process.exit(1);
}
console.log('check-style-literals: OK — no truncated CSS template literals.');
