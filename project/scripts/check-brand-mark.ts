import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { MARK_THEMES } from '../src/shared/brand-mark.mjs';
import { GLYPH_STROKE, TILE, TILE_GRADIENT } from '../src/shared/brand-mark.mjs';
import { THEMES } from '../src/shared/types';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const STYLES = path.join(ROOT, 'src', 'renderer', 'styles');

const failures: string[] = [];
const fail = (msg: string) => failures.push(msg);
const assert = (ok: boolean, msg: string) => { if (!ok) fail(msg); };

interface Rule { selectors: string[]; decls: Record<string, string> }

function rules(css: string): Rule[] {
  const src = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const out: Rule[] = [];
  let i = 0;
  while (i < src.length) {
    const open = src.indexOf('{', i);
    if (open === -1) break;
    const selector = src.slice(i, open).trim();
    let depth = 1;
    let j = open + 1;
    while (j < src.length && depth > 0) {
      if (src[j] === '{') depth++;
      else if (src[j] === '}') depth--;
      j++;
    }
    if (selector && !selector.startsWith('@')) {
      const decls: Record<string, string> = {};
      for (const m of src.slice(open + 1, j - 1).matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) {
        decls[m[1]] = m[2].trim();
      }
      out.push({ selectors: selector.split(',').map((s) => s.trim()), decls });
    }
    i = j;
  }
  return out;
}

const ALL_RULES = [
  ...rules(readFileSync(path.join(STYLES, 'tokens.css'), 'utf8')),
  ...rules(readFileSync(path.join(STYLES, 'themes.css'), 'utf8')),
];

function varsFor(theme: string): Record<string, string> {
  const map: Record<string, string> = {};
  for (const rule of ALL_RULES) {
    const applies = rule.selectors.some(
      (s) => s === ':root' || s === 'html'
        || s === `[data-theme='${theme}']` || s === `[data-theme="${theme}"]`,
    );
    if (applies) Object.assign(map, rule.decls);
  }
  return map;
}

function resolve(map: Record<string, string>, name: string, depth = 0): string | undefined {
  let value = map[name];
  if (value === undefined || depth > 24) return value;
  let guard = 0;
  while (/var\(/.test(value) && guard++ < 24) {
    const m = /var\(\s*(--[\w-]+)\s*(?:,\s*([\s\S]*?))?\)/.exec(value);
    if (!m) break;
    const replacement = map[m[1]] !== undefined
      ? resolve(map, m[1], depth + 1) ?? ''
      : (m[2] ?? '').trim();
    value = value.slice(0, m.index) + replacement + value.slice(m.index + m[0].length);
  }
  return value.trim();
}

const isHex = (v: string | undefined): v is string => typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v);
const channels = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const toLinear = (c: number) => (c / 255 <= 0.04045 ? c / 255 / 12.92 : ((c / 255 + 0.055) / 1.055) ** 2.4);

function luminance(hex: string): number {
  const [r, g, b] = channels(hex);
  return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

const toHex = (rgb: number[]) => '#' + rgb.map((c) => Math.round(c).toString(16).padStart(2, '0')).join('');

function faceAt(face: string[], t: number): string {
  const offsets = TILE_GRADIENT.stops.map(([offset]) => offset);
  const rgb = face.map(channels);
  for (let i = 1; i < offsets.length; i++) {
    if (t <= offsets[i]) {
      const u = (t - offsets[i - 1]) / (offsets[i] - offsets[i - 1]);
      return toHex(rgb[i - 1].map((v, k) => v + (rgb[i][k] - v) * u));
    }
  }
  return face[face.length - 1];
}

const GLYPH_TOP_T = (25 - GLYPH_STROKE / 2 - TILE.y) / TILE.h;
const GLYPH_BOTTOM_T = (69 + GLYPH_STROKE / 2 - TILE.y) / TILE.h;

const GENERATOR = path.join(ROOT, 'scripts', 'generate-app-icon.mjs');
const SCRATCH = mkdtempSync(path.join(tmpdir(), 'brand-mark-'));
process.on('exit', () => rmSync(SCRATCH, { recursive: true, force: true }));

function freshFavicon(id: string): Buffer | string {
  const out = path.join(SCRATCH, `${id}-32.png`);
  try {
    execFileSync(process.execPath, [GENERATOR, '--theme', id, '--size', '32', '--out', out], {
      cwd: ROOT, stdio: ['ignore', 'ignore', 'pipe'], timeout: 30_000,
    });
  } catch (e) {
    return `generator failed for ${id}: ${(e as { stderr?: Buffer }).stderr?.toString().trim() || (e as Error).message}`;
  }
  return readFileSync(out);
}

const ids = THEMES.map((t) => t.id);
const extra = Object.keys(MARK_THEMES).filter((id) => !ids.includes(id as never));
assert(extra.length === 0, `MARK_THEMES has palettes for themes that do not exist: ${extra.join(', ')}`);

for (const info of THEMES) {
  const id = info.id;
  const where = `${id} (${info.label})`;
  const palette = MARK_THEMES[id];
  if (!palette) {
    fail(`${where}: no MARK_THEMES palette. Every theme needs one — add it and re-run npm run build:icons.`);
    continue;
  }

  const vars = varsFor(id);

  const rawAccent = (() => {
    let raw: string | undefined;
    for (const rule of ALL_RULES) {
      const applies = rule.selectors.some(
        (s) => s === ':root' || s === `[data-theme='${id}']` || s === `[data-theme="${id}"]`,
      );
      if (applies && rule.decls['--accent-200']) raw = rule.decls['--accent-200'];
    }
    return raw;
  })();
  const ramp = /var\(--([a-z]+)-\d+\)/.exec(rawAccent ?? '')?.[1] ?? 'brass';

  const step = (n: number) => {
    const value = resolve(vars, `--${ramp}-${n}`);
    if (!isHex(value)) fail(`${where}: --${ramp}-${n} does not resolve to a plain hex (got ${value ?? 'nothing'}).`);
    return value;
  };
  const tokens = {
    200: step(200), 300: step(300), 400: step(400), 500: step(500), 600: step(600),
  } as Record<number, string | undefined>;
  if (Object.values(tokens).some((v) => !isHex(v))) continue;

  const sameSet = (got: readonly string[], want: readonly string[]) =>
    [...got].map((c) => c.toLowerCase()).sort().join() === [...want].map((c) => c.toLowerCase()).sort().join();

  assert(
    sameSet(palette.face, [tokens[200]!, tokens[400]!, tokens[600]!]),
    `${where}: face is ${palette.face.join(' ')} but --${ramp}-200/-400/-600 are `
      + `${tokens[200]} ${tokens[400]} ${tokens[600]}.`,
  );
  assert(
    sameSet(palette.flat, [tokens[300]!, tokens[500]!]),
    `${where}: flat is ${palette.flat.join(' ')} but --${ramp}-300/-500 are ${tokens[300]} ${tokens[500]}.`,
  );

  const descends = (list: readonly string[]) =>
    list.every((c, i) => i === 0 || luminance(list[i - 1]) > luminance(c));
  assert(descends(palette.face), `${where}: face is not ordered light → dark (${palette.face.join(' → ')}).`);
  assert(descends(palette.flat), `${where}: flat is not ordered light → dark (${palette.flat.join(' → ')}).`);

  const ladder = [palette.face[0], palette.flat[0], palette.face[1], palette.flat[1], palette.face[2]];
  assert(
    descends(ladder),
    `${where}: the ramp doubles back — ${ladder.join(' → ')} is not monotonic, so the tile will not read as metal.`,
  );

  const onAccent = resolve(vars, '--text-on-accent');
  const surface = resolve(vars, '--bg-surface');
  if (!isHex(onAccent) || !isHex(surface)) {
    fail(`${where}: --text-on-accent / --bg-surface do not resolve to plain hexes (${onAccent} / ${surface}).`);
    continue;
  }
  const expectedInk = palette.cut === 'paper' ? surface : onAccent;
  assert(
    palette.ink.toLowerCase() === expectedInk.toLowerCase(),
    `${where}: ink is ${palette.ink} but cut '${palette.cut}' means `
      + `${palette.cut === 'paper' ? '--bg-surface' : '--text-on-accent'} = ${expectedInk}.`,
  );

  const under = [faceAt(palette.face, GLYPH_TOP_T), faceAt(palette.face, GLYPH_BOTTOM_T)];
  const worst = (colour: string) => Math.min(...under.map((bg) => contrast(colour, bg)));
  const inkScore = worst(onAccent);

  const paperIsPaper = luminance(surface) > luminance(palette.face[0]);
  const paperScore = worst(surface);
  const better = !paperIsPaper || inkScore >= paperScore ? 'ink' : 'paper';
  assert(
    palette.cut !== 'paper' || paperIsPaper,
    `${where}: cut is 'paper' but --bg-surface ${surface} is darker than the tile — that is a second ink, not paper.`,
  );
  assert(
    palette.cut === better,
    `${where}: cut is '${palette.cut}' but '${better}' reads better on this face — `
      + `ink ${inkScore.toFixed(2)}:1 vs paper ${paperScore.toFixed(2)}:1 `
      + `against ${under.join(' and ')}.`,
  );
  const chosen = paperIsPaper ? Math.max(inkScore, paperScore) : inkScore;
  assert(
    chosen >= 3,
    `${where}: the best available S measures only ${chosen.toFixed(2)}:1 under the stroke. `
      + `Retune this theme's ramp — nothing in this table can fix a face that carries no S.`,
  );

  const favicon = path.join(ROOT, 'src', 'renderer', 'public', 'brand', `${id}-32.png`);
  let present = true;
  for (const file of [
    path.join(ROOT, 'src-tauri', 'icons', 'brand', `${id}.ico`),
    path.join(ROOT, 'src-tauri', 'icons', 'brand', `${id}.png`),
    favicon,
  ]) {
    if (!existsSync(file)) {
      present = false;
      fail(`${where}: ${path.relative(ROOT, file).replaceAll('\\', '/')} is missing — run npm run build:icons.`);
    }
  }
  if (!present) continue;

  const fresh = freshFavicon(id);
  if (typeof fresh === 'string') {
    fail(`${where}: ${fresh}`);
    continue;
  }
  assert(
    fresh.equals(readFileSync(favicon)),
    `${where}: ${path.relative(ROOT, favicon).replaceAll('\\', '/')} is stale — it is not what `
      + `scripts/generate-app-icon.mjs draws from the current MARK_THEMES.${id.includes('-') ? `'${id}'` : id} `
      + `(${fresh.length} bytes fresh vs ${readFileSync(favicon).length} on disk). Run npm run build:icons and commit all three rasters.`,
  );
}

if (failures.length) {
  console.error(`Brand mark: ${failures.length} problem${failures.length === 1 ? '' : 's'}.`);
  for (const f of failures) console.error('  ' + f);
  process.exit(1);
}
console.log(`Brand mark: ${THEMES.length} palettes match themes.css, read at 16px, and their icons on disk are cut from them.`);
