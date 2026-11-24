#!/usr/bin/env node

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', 'src');

const ALLOWED = new Set([
  '.topbar',
  '.sidebar-header',
  '.window-drag-strip',
  '.float-titlebar-drag',
  '.drag-region',
  'h3',
  '.license-gate',
  '.hub-gate',
  '.pg-backdrop',
  '.fv-container--floating',
]);

const findings = [];

function selectorFor(text, index) {
  const before = text.slice(0, index);
  const lines = before.split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    const m = lines[i].match(/^\s*([.#]?[a-zA-Z][\w-]*(?:[^{};]*)?)\s*\{\s*$/);
    if (m) return m[1].trim().split(/[\s,>:]/)[0];
  }
  return '(unknown)';
}

function stripComments(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' '))
    .replace(/\/\/[^\n]*/g, (c) => ' '.repeat(c.length));
}

function scan(file) {
  const raw = fs.readFileSync(file, 'utf8');
  const src = stripComments(raw);
  const re = /-webkit-app-region:\s*drag/g;
  let m;
  while ((m = re.exec(src)) !== null) {
    const sel = selectorFor(src, m.index);
    if (ALLOWED.has(sel)) continue;
    findings.push(
      `${path.relative(ROOT, file)}:${src.slice(0, m.index).split('\n').length} — ` +
        `"${sel}" is draggable but is not window chrome. A drag region stops ` +
        'everything inside it (and sometimes on top of it) from receiving clicks.',
    );
  }
}

function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full);
    else if (/\.(tsx?|css)$/.test(entry.name)) scan(full);
  }
}

walk(ROOT);

{
  const css = fs.readFileSync(path.join(ROOT, 'renderer', 'styles', 'components.css'), 'utf8');
  const card = css.match(/\.license-card\s*\{[\s\S]*?\}/);
  const optsOut = card && /-webkit-app-region:\s*no-drag/.test(card[0]);
  const gateDrags = /\.license-gate\s*\{[\s\S]*?-webkit-app-region:\s*drag/.test(css);
  if (gateDrags && !optsOut) {
    findings.push(
      'renderer/styles/components.css — ".license-gate" is a drag region but ' +
      '".license-card" no longer sets -webkit-app-region: no-drag, so the licence ' +
      'key field will not accept clicks.',
    );
  }
}

{
  const gate = fs.readFileSync(
    path.join(ROOT, 'renderer', 'components', 'layout', 'ProjectGateScreen.tsx'), 'utf8');
  const dragsWholeScreen = /\.pg-backdrop\s*\{[\s\S]*?-webkit-app-region:\s*drag/.test(gate);
  const containerOptsOut = /\.pg-container[\s\S]{0,400}?-webkit-app-region:\s*no-drag/.test(gate);
  const controlsOptOut = /\.pg-backdrop button[\s\S]{0,400}?-webkit-app-region:\s*no-drag/.test(gate);
  if (dragsWholeScreen && !(containerOptsOut && controlsOptOut)) {
    findings.push(
      'renderer/components/layout/ProjectGateScreen.tsx — ".pg-backdrop" is a ' +
      'drag region but its controls no longer opt out, so nothing on the project ' +
      'picker will accept clicks.',
    );
  }
}

{
  const css = fs.readFileSync(path.join(ROOT, 'renderer', 'styles', 'files.css'), 'utf8');
  const stripDrags =
    /\.fv-container--floating\s+\.fv-tabstrip\s*\{[\s\S]*?-webkit-app-region:\s*drag/.test(css);
  const optsOut = ['.fv-tab', '.fv-tabs-arrow', '.fv-path-segment'].every((sel) =>
    new RegExp(
      `\\.fv-container--floating\\s+\\${sel}[\\s\\S]{0,300}?-webkit-app-region:\\s*no-drag`,
    ).test(css));
  if (stripDrags && !optsOut) {
    findings.push(
      'renderer/styles/files.css — the detached editor\'s ".fv-tabstrip" is a drag ' +
      'region but its tabs, arrows or path segments no longer set ' +
      '-webkit-app-region: no-drag, so nothing on the strip will accept clicks.',
    );
  }
}

{
  const css = fs.readFileSync(path.join(ROOT, 'renderer', 'styles', 'global.css'), 'utf8');
  if (!/\*\s*,\s*\*::before\s*,\s*\*::after\s*\{\s*-webkit-app-region:\s*initial;?\s*\}/.test(stripComments(css))) {
    findings.push(
      'renderer/styles/global.css — the `*, *::before, *::after { -webkit-app-region: ' +
      'initial; }` reset is gone, so anything moving inside a no-drag panel makes ' +
      'WebView2 rebuild the title-bar drag windows on every frame.',
    );
  }
}
(function noNone(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) noNone(full);
    else if (/\.(tsx?|css)$/.test(entry.name)) {
      const src = stripComments(fs.readFileSync(full, 'utf8'));
      const m = src.match(/app-region:\s*none|AppRegion:\s*['"]none['"]/);
      if (m) {
        findings.push(
          `${path.relative(ROOT, full)}:${src.slice(0, m.index).split('\n').length} — ` +
          'app-region `none` reads as no-drag in WebView2; use `initial` for "no region".',
        );
      }
    }
  }
})(ROOT);

if (findings.length) {
  console.error('check-drag-regions: FAILED\n  ' + findings.join('\n  ') + '\n');
  process.exit(1);
}
console.log('check-drag-regions: OK — drag regions confined to window chrome.');
