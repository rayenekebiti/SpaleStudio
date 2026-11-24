#!/usr/bin/env node

import { deflateSync } from 'node:zlib';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  GLYPH,
  GLYPH_STROKE,
  MARK_THEMES,
  TILE,
  TILE_CENTRE,
  TILE_GRADIENT,
  faceStops,
  flatStops,
  glyphCentre,
  glyphPath,
  markPalette,
} from '../src/shared/brand-mark.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const ASSETS = path.join(REPO_ROOT, 'assets');

const hex = (s) => [
  parseInt(s.slice(1, 3), 16),
  parseInt(s.slice(3, 5), 16),
  parseInt(s.slice(5, 7), 16),
];

const DEFAULT_PALETTE = MARK_THEMES.dark;
const WHITE = [255, 255, 255];

const rampFrom = (stops) => stops.map(([offset, colour]) => [offset, hex(colour)]);

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const mix = (a, b, t) => a + (b - a) * t;
const mixRgb = (a, b, t) => [mix(a[0], b[0], t), mix(a[1], b[1], t), mix(a[2], b[2], t)];
const DEG = Math.PI / 180;

function gradientAt(stops, t) {
  const u = clamp01(t);
  for (let i = 1; i < stops.length; i++) {
    if (u <= stops[i][0]) {
      const [p0, c0] = stops[i - 1];
      const [p1, c1] = stops[i];
      const span = p1 - p0 || 1;
      return mixRgb(c0, c1, (u - p0) / span);
    }
  }
  return stops[stops.length - 1][1];
}

function sdRoundedRect(px, py, cx, cy, halfW, halfH, r) {
  const qx = Math.abs(px - cx) - (halfW - r);
  const qy = Math.abs(py - cy) - (halfH - r);
  const outside = Math.hypot(Math.max(qx, 0), Math.max(qy, 0));
  return outside + Math.min(Math.max(qx, qy), 0) - r;
}

function sdSegment(px, py, ax, ay, bx, by) {
  const vx = bx - ax;
  const vy = by - ay;
  const wx = px - ax;
  const wy = py - ay;
  const len2 = vx * vx + vy * vy;
  const t = len2 > 0 ? clamp01((wx * vx + wy * vy) / len2) : 0;
  return Math.hypot(wx - vx * t, wy - vy * t);
}

function sdArc(px, py, cx, cy, r, a0, a1) {
  const TAU = Math.PI * 2;
  let phi = Math.atan2(py - cy, px - cx);
  while (phi < a0) phi += TAU;
  while (phi >= a0 + TAU) phi -= TAU;
  if (phi > a1) {
    const toEnd = phi - a1;
    const toStart = a0 + TAU - phi;
    phi = toEnd <= toStart ? a1 : a0;
  }
  return Math.hypot(px - (cx + r * Math.cos(phi)), py - (cy + r * Math.sin(phi)));
}

const coverage = (sd, feather) => clamp01(0.5 - sd / feather);

function over(dst, rgb, alpha) {
  if (!(alpha > 0)) return;
  const a = clamp01(alpha);
  const outA = a + dst[3] * (1 - a);
  if (outA <= 0) {
    dst[0] = dst[1] = dst[2] = dst[3] = 0;
    return;
  }
  for (let c = 0; c < 3; c++) {
    dst[c] = (rgb[c] * a + dst[c] * dst[3] * (1 - a)) / outA;
  }
  dst[3] = outA;
}

const GLYPH_HALF_W = GLYPH_STROKE / 2;

const { x: GLYPH_CX, y: GLYPH_CY } = glyphCentre();

function sdGlyphCore(x, y) {
  let d = Infinity;
  for (const p of GLYPH) {
    d = Math.min(
      d,
      p.kind === 'segment'
        ? sdSegment(x, y, p.from[0], p.from[1], p.to[0], p.to[1])
        : sdArc(x, y, p.centre[0], p.centre[1], p.r, p.span[0] * DEG, p.span[1] * DEG),
    );
  }
  return d;
}

const VARIANTS = {
  app: {
    tile: {
      cx: TILE_CENTRE.x,
      cy: TILE_CENTRE.y,
      halfW: TILE.w / 2,
      halfH: TILE.h / 2,
      r: TILE.rx,
    },
    stops: (p) => rampFrom(faceStops(p)),
    gradFrom: [TILE_GRADIENT.from.x, TILE_GRADIENT.from.y],
    gradTo: [TILE_GRADIENT.to.x, TILE_GRADIENT.to.y],
    glyphScale: 1,
    glyphExtraHalf: 0,
    topHighlight: 0.55,
    topSheen: 0.07,
    bottomShade: 0.22,
    engrave: 0.3,
  },

  touch: {
    tile: { cx: 50, cy: 50, halfW: 50, halfH: 50, r: 0 },
    stops: (p) => rampFrom(faceStops(p)),
    gradFrom: [50, 0],
    gradTo: [50, 100],
    glyphScale: 0.86,
    glyphExtraHalf: 0,
    topHighlight: 0,
    topSheen: 0.07,
    bottomShade: 0,
    engrave: 0.3,
  },

  tray: {
    tile: {
      cx: 50,
      cy: 50,
      halfW: 48.5,
      halfH: 48.5,
      r: (TILE.rx / TILE.w) * 97,
    },
    stops: (p) => rampFrom(flatStops(p)),
    gradFrom: [50, 1.5],
    gradTo: [50, 98.5],
    glyphScale: 1.16,
    glyphExtraHalf: 0.9,
    topHighlight: 0.35,
    topSheen: 0,
    bottomShade: 0.34,
    engrave: 0,
  },
};

function renderRgba(variantName, size, palette = DEFAULT_PALETTE) {
  const v = VARIANTS[variantName];
  const tileStops = v.stops(palette);
  const glyphInk = hex(palette.ink);
  const faceBottom = hex(palette.face[2]);
  const engraveColour = palette.cut === 'paper' ? faceBottom : WHITE;
  const U = size / 100;
  const feather = 1.15 / U;

  const gdx = v.gradTo[0] - v.gradFrom[0];
  const gdy = v.gradTo[1] - v.gradFrom[1];
  const glen2 = gdx * gdx + gdy * gdy;

  const tileTop = v.tile.cy - v.tile.halfH;
  const tileBottom = v.tile.cy + v.tile.halfH;
  const glyphHalf = (GLYPH_HALF_W + v.glyphExtraHalf) * v.glyphScale;

  const glyphSd = (x, y) => {
    const gx = (x - v.tile.cx) / v.glyphScale + GLYPH_CX;
    const gy = (y - v.tile.cy) / v.glyphScale + GLYPH_CY;
    return sdGlyphCore(gx, gy) * v.glyphScale - glyphHalf;
  };

  const out = Buffer.alloc(size * size * 4);
  const px = [0, 0, 0, 0];

  for (let y = 0; y < size; y++) {
    const fy = (y + 0.5) / U;
    for (let x = 0; x < size; x++) {
      const fx = (x + 0.5) / U;
      px[0] = px[1] = px[2] = px[3] = 0;

      const tileSd = sdRoundedRect(
        fx, fy, v.tile.cx, v.tile.cy, v.tile.halfW, v.tile.halfH, v.tile.r,
      );
      const tileA = coverage(tileSd, feather);
      if (tileA > 0) {
        const t = glen2 > 0
          ? ((fx - v.gradFrom[0]) * gdx + (fy - v.gradFrom[1]) * gdy) / glen2
          : 0;
        over(px, gradientAt(tileStops, t), tileA);

        const depth = -tileSd;

        if (v.topSheen > 0) {
          const s = clamp01(1 - (fy - tileTop) / 46);
          over(px, WHITE, s * s * v.topSheen * tileA);
        }

        if (v.topHighlight > 0) {
          const band = clamp01(1 - Math.abs(depth - 2.2) / 2.0);
          const facing = clamp01(1 - (fy - tileTop) / 30);
          over(px, WHITE, band * facing * facing * v.topHighlight * tileA);
        }

        if (v.bottomShade > 0) {
          const band = clamp01(1 - Math.abs(depth - 1.6) / 2.2);
          const facing = clamp01(1 - (tileBottom - fy) / 26);
          over(px, faceBottom, band * facing * facing * v.bottomShade * tileA);
        }
      }

      if (tileA > 0) {
        const gsd = glyphSd(fx, fy);

        if (v.engrave > 0) {
          const above = coverage(glyphSd(fx, fy - 1.3), feather);
          const here = coverage(gsd, feather);
          over(px, engraveColour, Math.max(0, above - here) * v.engrave * tileA);
        }

        over(px, glyphInk, coverage(gsd, feather) * tileA);
      }

      const o = (y * size + x) * 4;
      out[o] = Math.round(clamp01(px[0] / 255) * 255);
      out[o + 1] = Math.round(clamp01(px[1] / 255) * 255);
      out[o + 2] = Math.round(clamp01(px[2] / 255) * 255);
      out[o + 3] = Math.round(clamp01(px[3]) * 255);
    }
  }
  return out;
}

function renderTemplateRgba(size) {
  const U = size / 100;
  const feather = 1.15 / U;
  const scale = 1.42;
  const glyphHalf = (GLYPH_HALF_W + 0.7) * scale;

  const out = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) {
    const fy = (y + 0.5) / U;
    for (let x = 0; x < size; x++) {
      const fx = (x + 0.5) / U;
      const gx = (fx - 50) / scale + GLYPH_CX;
      const gy = (fy - 50) / scale + GLYPH_CY;
      const sd = sdGlyphCore(gx, gy) * scale - glyphHalf;
      const o = (y * size + x) * 4;
      out[o] = out[o + 1] = out[o + 2] = 0;
      out[o + 3] = Math.round(coverage(sd, feather) * 255);
    }
  }
  return out;
}

const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();

function crc32(buf) {
  let c = -1;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}

function encodePng(rgba, size) {
  const stride = size * 4;
  const raw = Buffer.alloc(size * (stride + 1));
  for (let y = 0; y < size; y++) {
    raw[y * (stride + 1)] = 0;
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function encodeBmpDib(rgba, size) {
  const rowXor = size * 4;
  const maskStride = ((((size + 31) / 32) | 0) * 4);
  const header = Buffer.alloc(40);
  header.writeUInt32LE(40, 0);
  header.writeInt32LE(size, 4);
  header.writeInt32LE(size * 2, 8);
  header.writeUInt16LE(1, 12);
  header.writeUInt16LE(32, 14);
  header.writeUInt32LE(0, 16);
  header.writeUInt32LE(rowXor * size + maskStride * size, 20);

  const xor = Buffer.alloc(rowXor * size);
  const mask = Buffer.alloc(maskStride * size);
  for (let y = 0; y < size; y++) {
    const srcRow = (size - 1 - y) * size * 4;
    const dstRow = y * rowXor;
    const maskRow = y * maskStride;
    for (let x = 0; x < size; x++) {
      const s = srcRow + x * 4;
      const d = dstRow + x * 4;
      xor[d] = rgba[s + 2];
      xor[d + 1] = rgba[s + 1];
      xor[d + 2] = rgba[s];
      xor[d + 3] = rgba[s + 3];
      if (rgba[s + 3] === 0) {
        mask[maskRow + (x >> 3)] |= 0x80 >> (x & 7);
      }
    }
  }
  return Buffer.concat([header, xor, mask]);
}

function encodeIco(images) {
  const count = images.length;
  const dir = Buffer.alloc(6);
  dir.writeUInt16LE(0, 0);
  dir.writeUInt16LE(1, 2);
  dir.writeUInt16LE(count, 4);

  const entries = [];
  let offset = 6 + count * 16;
  for (const img of images) {
    const e = Buffer.alloc(16);
    e[0] = img.size >= 256 ? 0 : img.size;
    e[1] = img.size >= 256 ? 0 : img.size;
    e[2] = 0;
    e[3] = 0;
    e.writeUInt16LE(1, 4);
    e.writeUInt16LE(32, 6);
    e.writeUInt32LE(img.data.length, 8);
    e.writeUInt32LE(offset, 12);
    entries.push(e);
    offset += img.data.length;
  }

  return Buffer.concat([dir, ...entries, ...images.map((i) => i.data)]);
}

const written = [];
function emit(file, buf) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, buf);
  written.push({ file: path.relative(REPO_ROOT, file).replace(/\\/g, '/'), bytes: buf.length });
}

const FAVICON_MARK = '<!-- generated: npm run build:icons -->';

function faviconSvg(palette = DEFAULT_PALETTE) {
  const inset = TILE.x;
  const far = inset + TILE.w;
  const dy = 50 - glyphCentre().y;
  const stops = (extra) =>
    faceStops(palette).map(([o, c]) => `<stop offset='${o}' stop-color='${c}'${extra}/>`).join('');

  return (
    `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'>` +
    `<defs>` +
    `<linearGradient id='f' x1='50' y1='${inset}' x2='50' y2='${far}' gradientUnits='userSpaceOnUse'>${stops('')}</linearGradient>` +
    `<linearGradient id='r' x1='50' y1='${inset}' x2='50' y2='${far}' gradientUnits='userSpaceOnUse'>` +
    `<stop offset='0' stop-color='#ffffff' stop-opacity='.5'/>` +
    `<stop offset='.5' stop-color='#ffffff' stop-opacity='0'/>` +
    `<stop offset='1' stop-color='#000000' stop-opacity='.18'/>` +
    `</linearGradient>` +
    `</defs>` +
    `<rect x='${inset}' y='${inset}' width='${TILE.w}' height='${TILE.h}' rx='${TILE.rx}' fill='url(#f)'/>` +
    `<rect x='${inset + 1}' y='${inset + 1}' width='${TILE.w - 2}' height='${TILE.h - 2}' rx='${TILE.rx - 1}' fill='none' stroke='url(#r)' stroke-width='2'/>` +
    `<path transform='translate(0 ${dy})' d='${glyphPath()}' fill='none' stroke='${palette.ink}' stroke-width='${GLYPH_STROKE}' stroke-linecap='round' stroke-linejoin='round'/>` +
    `</svg>`
  );
}

const faviconDataUri = () =>
  'data:image/svg+xml,' +
  faviconSvg().replace(/[#<>"%{}|\\^`]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());

function writeFavicon() {
  const file = path.join(REPO_ROOT, 'src', 'renderer', 'index.html');
  const html = readFileSync(file, 'utf8');
  const link = `  ${FAVICON_MARK}\n  <link rel="icon" type="image/svg+xml" href="${faviconDataUri()}" />`;
  const re = new RegExp(
    `[ \\t]*${FAVICON_MARK.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\n[ \\t]*<link rel="icon"[\\s\\S]*?/>`,
  );
  if (!re.test(html)) {
    throw new Error(
      `index.html has no generated favicon block.\n` +
        `Expected a line containing ${FAVICON_MARK} followed by <link rel="icon" … />.`,
    );
  }
  const next = html.replace(re, link);
  if (next !== html) {
    writeFileSync(file, next);
    written.push({ file: 'src/renderer/index.html', bytes: Buffer.byteLength(next) });
  }
}

function argValue(flag, fallback) {
  const i = process.argv.indexOf(flag);
  return i !== -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const explicitSize = process.argv.includes('--size');
const explicitOut = process.argv.includes('--out');

if (explicitSize || explicitOut) {
  const size = Number(argValue('--size', '1024'));
  if (!Number.isFinite(size) || size < 16) {
    throw new Error(`--size must be a number >= 16, got "${argValue('--size', '1024')}"`);
  }
  const out = path.resolve(REPO_ROOT, argValue('--out', path.join('assets', 'icon.png')));
  const themeId = argValue('--theme', 'dark');
  if (!(themeId in MARK_THEMES)) {
    throw new Error(
      `--theme must be one of: ${Object.keys(MARK_THEMES).join(', ')} — got "${themeId}"`,
    );
  }
  emit(out, encodePng(renderRgba('app', size, markPalette(themeId)), size));
} else {
  emit(path.join(ASSETS, 'icon.png'), encodePng(renderRgba('app', 1024), 1024));

  const ICO_SIZES = [16, 24, 32, 48, 64, 128, 256];
  const icoImages = ICO_SIZES.map((size) => {
    const rgba = renderRgba(size <= 16 ? 'tray' : 'app', size);
    return {
      size,
      data: size >= 256 ? encodePng(rgba, size) : encodeBmpDib(rgba, size),
    };
  });
  emit(path.join(ASSETS, 'icon.ico'), encodeIco(icoImages));

  emit(path.join(ASSETS, 'tray.png'), encodePng(renderRgba('tray', 16), 16));
  emit(path.join(ASSETS, 'tray@2x.png'), encodePng(renderRgba('tray', 32), 32));
  emit(path.join(ASSETS, 'tray@3x.png'), encodePng(renderRgba('tray', 48), 48));

  emit(path.join(ASSETS, 'trayTemplate.png'), encodePng(renderTemplateRgba(16), 16));
  emit(path.join(ASSETS, 'trayTemplate@2x.png'), encodePng(renderTemplateRgba(32), 32));

  const PUBLIC_DIR = path.join(REPO_ROOT, 'src', 'renderer', 'public');
  emit(path.join(PUBLIC_DIR, 'apple-touch-icon.png'), encodePng(renderRgba('touch', 180), 180));
  emit(path.join(PUBLIC_DIR, 'icon-192.png'), encodePng(renderRgba('touch', 192), 192));
  emit(path.join(PUBLIC_DIR, 'icon-512.png'), encodePng(renderRgba('touch', 512), 512));
  emit(
    path.join(PUBLIC_DIR, 'manifest.webmanifest'),
    Buffer.from(
      JSON.stringify(
        {
          name: 'SpaleStudio',
          short_name: 'SpaleStudio',
          start_url: './',
          scope: './',
          display: 'standalone',
          orientation: 'any',
          background_color: '#131211',
          theme_color: '#131211',
          icons: [
            { src: './icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any maskable' },
            { src: './icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any maskable' },
          ],
        },
        null,
        2,
      ) + '\n',
    ),
  );

  const BRAND_ICONS = path.join(REPO_ROOT, 'src-tauri', 'icons', 'brand');
  const BRAND_PUBLIC = path.join(PUBLIC_DIR, 'brand');
  for (const [id, palette] of Object.entries(MARK_THEMES)) {
    emit(
      path.join(BRAND_ICONS, `${id}.ico`),
      encodeIco(
        ICO_SIZES.map((size) => {
          const rgba = renderRgba(size <= 16 ? 'tray' : 'app', size, palette);
          return { size, data: size >= 256 ? encodePng(rgba, size) : encodeBmpDib(rgba, size) };
        }),
      ),
    );
    emit(path.join(BRAND_ICONS, `${id}.png`), encodePng(renderRgba('tray', 64, palette), 64));
    emit(
      path.join(BRAND_PUBLIC, `${id}-32.png`),
      encodePng(renderRgba('app', 32, palette), 32),
    );
  }

  writeFavicon();
}

const pad = Math.max(...written.map((w) => w.file.length));
for (const w of written) {
  console.log(`  ${w.file.padEnd(pad)}  ${w.bytes.toLocaleString('en-US')} bytes`);
}
console.log(`wrote ${written.length} file${written.length === 1 ? '' : 's'}`);
