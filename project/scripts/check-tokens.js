#!/usr/bin/env node
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const SRC = path.join(ROOT, 'src', 'renderer');

const RUNTIME_DEFINED = new Set([
  '--card-accent', '--tmpl-color', '--cm-tab-px',
  '--seek-pct', '--vol-pct', '--npb-seek-pct', '--npb-vol-pct',
  '--ap-seek-pct', '--ap-vol-pct', '--i',
  '--ws-accent', '--chip-rgb', '--tile-accent', '--pane-accent', '--swatch',
  '--stat-tone', '--rps-tone', '--task-tone', '--msg-tone', '--cap-color',
  '--card-hue',
]);

const VENDOR_PREFIXES = ['--color-', '--font-family-', '--flexlayout'];

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (/\.(css|tsx|ts)$/.test(entry.name)) out.push(full);
  }
  return out;
}

const files = walk(SRC);
const defined = new Set(RUNTIME_DEFINED);
const used = new Map();

for (const file of files) {
  const text = fs.readFileSync(file, 'utf8');
  text.split(/\r?\n/).forEach((line, i) => {
    for (const m of line.matchAll(/(^|[{;\s"'])(--[a-zA-Z0-9-]+)\s*:/g)) {
      defined.add(m[2]);
    }
    for (const m of line.matchAll(/var\(\s*(--[a-zA-Z0-9-]+)\s*([,)])/g)) {
      if (m[2] === ',') continue;
      const rel = path.relative(ROOT, file).replace(/\\/g, '/');
      if (!used.has(m[1])) used.set(m[1], new Set());
      used.get(m[1]).add(`${rel}:${i + 1}`);
    }
  });
}

const missing = [];
for (const [name, sites] of used) {
  if (defined.has(name)) continue;
  if (VENDOR_PREFIXES.some((p) => name.startsWith(p))) continue;
  missing.push({ name, sites: [...sites] });
}

if (missing.length === 0) {
  console.log(`check-tokens: OK — ${used.size} custom properties used, all defined.`);
  process.exit(0);
}

console.error(`check-tokens: ${missing.length} custom propert${missing.length === 1 ? 'y is' : 'ies are'} used but never defined.\n`);
for (const { name, sites } of missing.sort((a, b) => b.sites.length - a.sites.length)) {
  console.error(`  ${name}  (${sites.length} use${sites.length === 1 ? '' : 's'})`);
  for (const site of sites.slice(0, 5)) console.error(`      ${site}`);
  if (sites.length > 5) console.error(`      … and ${sites.length - 5} more`);
}
console.error('\nDefine them in src/renderer/styles/tokens.css or themes.css, or give each use a fallback.');
process.exit(1);
