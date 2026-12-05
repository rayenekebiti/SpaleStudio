#!/usr/bin/env node

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const DIRS = ['src', 'scripts'];
const EXT = new Set(['.ts', '.tsx', '.js', '.cjs', '.mjs']);
const SKIP = new Set(['node_modules', 'dist', 'release', 'native-cache']);

const CARVE_OUTS = [
  /zenithLight/,
  /zenith-ctx/,
  /zenith-context-menu-styles/,
  /zenith-notification/,
  /\[zenith\]/,
];

const KNOWN_CASTS = new Map([
  ['src/renderer/components/android/AndroidPreviewPanel.tsx', 1],
  ['src/renderer/components/android/LiveDeviceMirror.tsx', 2],
  ['src/renderer/components/media/PlaylistPanel.tsx', 1],
]);

const CAST_RE = /\(\s*window\s+as\s+(?:any|unknown\s+as\s*\{[^}]*\bspalestudio\b[^}]*\})\s*\)\s*[.?]*\s*spalestudio|\bspalestudio\b\s*:\s*Record<string,\s*unknown>/g;

function walk(dir, out = []) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    if (e.isDirectory()) {
      if (!SKIP.has(e.name)) walk(path.join(dir, e.name), out);
    } else if (EXT.has(path.extname(e.name))) {
      out.push(path.join(dir, e.name));
    }
  }
  return out;
}

const findings = [];
const castCounts = new Map();

for (const dir of DIRS) {
  for (const file of walk(path.join(ROOT, dir))) {
    if (file === __filename) continue;
    const rel = path.relative(ROOT, file).split(path.sep).join('/');
    const text = fs.readFileSync(file, 'utf8');

    if (text.includes('zenith')) {
      text.split('\n').forEach((line, i) => {
        if (!line.includes('zenith')) return;
        if (CARVE_OUTS.some((rx) => rx.test(line))) return;
        findings.push(
          `${rel}:${i + 1} — the bridge is \`window.spalestudio\`, not \`zenith\`. ` +
          `Nothing else in the toolchain will tell you this line is dead: ` +
          `${line.trim().slice(0, 90)}`,
        );
      });
    }

    const casts = text.match(CAST_RE);
    if (casts) castCounts.set(rel, casts.length);
  }
}

for (const [rel, found] of castCounts) {
  const allowed = KNOWN_CASTS.get(rel) ?? 0;
  if (found > allowed) {
    findings.push(
      `${rel} — ${found} cast(s) reach the bridge, ${allowed} allowed. A cast ` +
      `hides the property name from both tsc and grep, and every existing one ` +
      `fails silently. Call it through the typed \`window.spalestudio\` instead.`,
    );
  }
}

const SHELL = path.resolve(ROOT, 'src-tauri', 'src', 'main.rs');
if (fs.existsSync(SHELL)) {
  const shell = fs.readFileSync(SHELL, 'utf8');
  const assigned = shell.match(/window\.([A-Za-z_$][\w$]*)\s*=\s*new Proxy/g) || [];
  if (assigned.length !== 1 || !assigned[0].includes('window.spalestudio')) {
    findings.push(
      `${path.relative(ROOT, SHELL)} — expected exactly one window.spalestudio = new Proxy(…), ` +
      `found ${assigned.length}: ${assigned.join(', ') || 'none'}. The renderer reads ` +
      `this key by name and nothing type-checks the pair.`,
    );
  }
} else {
  console.log('check-bridge-name: no shell checkout beside this one — the injected name was not checked.');
}

const declared = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'App.tsx'), 'utf8');
if (!/interface Window\s*\{[\s\S]{0,200}?spalestudio\s*:/.test(declared)) {
  findings.push(
    'src/renderer/App.tsx — the global Window declaration no longer names ' +
    '`spalestudio`. Because these declarations merge across three files, losing ' +
    'one of them does NOT turn the build red.',
  );
}

if (findings.length) {
  console.error('check-bridge-name: FAILED\n  ' + findings.join('\n  ') + '\n');
  process.exit(1);
}
console.log('check-bridge-name: OK — the bridge is `spalestudio` everywhere, and no new casts hide it.');
