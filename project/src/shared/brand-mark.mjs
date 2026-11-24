export const BRASS = {
  200: '#efdca9',
  300: '#e3c77c',
  400: '#d4af56',
  500: '#c29a3b',
  600: '#a07e2b',
};

export const INK = '#17140d';

export const MARK_THEMES = {
  dark:        { face: [BRASS[200], BRASS[400], BRASS[600]], flat: [BRASS[300], BRASS[500]], ink: INK, cut: 'ink' },
  pink:        { face: ['#f6c8d9', '#ef7a9b', '#a85474'], flat: ['#eda6c1', '#c96a90'], ink: '#17140d', cut: 'ink' },
  graphite:    { face: ['#ccd8ea', '#8ba7d0', '#466eaa'], flat: ['#afc2de', '#678bc1'], ink: '#17140d', cut: 'ink' },
  light:       { face: [BRASS[200], BRASS[400], BRASS[600]], flat: [BRASS[300], BRASS[500]], ink: INK, cut: 'ink' },
  void:        { face: ['#e6e6e6', '#c8c8c8', '#8f8f8f'], flat: ['#d6d6d6', '#b0b0b0'], ink: '#17140d', cut: 'ink' },
  'neon-rain': { face: ['#c0ebf2', '#6fd2e2', '#29b2c7'], flat: ['#99dfea', '#49c6da'], ink: '#17140d', cut: 'ink' },
  nocturne:    { face: ['#f3d3e9', '#df86c4', '#cb3a9f'], flat: ['#eaaed8', '#d562b3'], ink: '#17140d', cut: 'ink' },
  driftwood:   { face: ['#efc9b3', '#df9062', '#ba5c26'], flat: ['#e8ae8d', '#d7753c'], ink: '#17140d', cut: 'ink' },
  kiln:        { face: ['#f2b79c', '#e67947', '#b44a18'], flat: ['#ec9a74', '#e05c1f'], ink: '#17140d', cut: 'ink' },
  glacier:     { face: ['#d1e2ea', '#8eb9cc', '#4d8eac'], flat: ['#b2cfdc', '#6fa5be'], ink: '#17140d', cut: 'ink' },
  acid:        { face: ['#cbe3a1', '#a1cd56', '#6f952d'], flat: ['#b7d87d', '#8cbc38'], ink: '#17140d', cut: 'ink' },
  velvet:      { face: ['#eae0f5', '#bd9fdf', '#8b57c7'], flat: ['#d7c6ec', '#a57dd4'], ink: '#17140d', cut: 'ink' },
  rosewood:    { face: ['#eecdd3', '#d68592', '#bb3e53'], flat: ['#e3abb4', '#cb6274'], ink: '#17140d', cut: 'ink' },
  chalk:       { face: ['#27a5a1', '#155b59', '#0f3e3c'], flat: ['#1c7875', '#114a48'], ink: '#ffffff', cut: 'ink' },
};

export function markPalette(themeId) {
  return MARK_THEMES[themeId] ?? MARK_THEMES.dark;
}

export function faceStops(palette) {
  return TILE_GRADIENT.stops.map(([offset], i) => [offset, palette.face[i]]);
}

export function flatStops(palette) {
  return [
    [0, palette.flat[0]],
    [1, palette.flat[1]],
  ];
}

export const TILE = { x: 7, y: 4, w: 86, h: 86, rx: 22 };

export const TILE_CENTRE = {
  x: TILE.x + TILE.w / 2,
  y: TILE.y + TILE.h / 2,
};

export const TILE_GRADIENT = {
  from: { x: 50, y: TILE.y },
  to: { x: 50, y: TILE.y + TILE.h },
  stops: [
    [0, BRASS[200]],
    [0.45, BRASS[400]],
    [1, BRASS[600]],
  ],
};

export const GLYPH_STROKE = 11;

export const GLYPH = [
  { kind: 'segment', from: [71, 25], to: [46, 25] },
  { kind: 'arc', centre: [46, 36], r: 11, span: [90, 270], forward: false },
  { kind: 'segment', from: [46, 47], to: [56, 47] },
  { kind: 'arc', centre: [56, 58], r: 11, span: [-90, 90], forward: true },
  { kind: 'segment', from: [56, 69], to: [29, 69] },
];

const RAD = Math.PI / 180;
const round = (n) => Math.round(n * 1000) / 1000;

function polar(centre, r, deg) {
  return [centre[0] + r * Math.cos(deg * RAD), centre[1] + r * Math.sin(deg * RAD)];
}

function endpoints(p) {
  if (p.kind === 'segment') return { start: p.from, end: p.to };
  const [a0, a1] = p.span;
  const [from, to] = p.forward ? [a0, a1] : [a1, a0];
  return { start: polar(p.centre, p.r, from), end: polar(p.centre, p.r, to) };
}

export function glyphPath() {
  const first = endpoints(GLYPH[0]).start;
  let d = `M${round(first[0])} ${round(first[1])}`;
  for (const p of GLYPH) {
    const { end } = endpoints(p);
    if (p.kind === 'segment') {
      d += ` L${round(end[0])} ${round(end[1])}`;
    } else {
      const large = p.span[1] - p.span[0] > 180 ? 1 : 0;
      d += ` A${p.r} ${p.r} 0 ${large} ${p.forward ? 1 : 0} ${round(end[0])} ${round(end[1])}`;
    }
  }
  return d;
}

export function glyphStrokedBounds(strokeWidth = GLYPH_STROKE) {
  const half = strokeWidth / 2;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  const include = (x, y) => {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  };

  for (const p of GLYPH) {
    if (p.kind === 'segment') {
      include(p.from[0], p.from[1]);
      include(p.to[0], p.to[1]);
      continue;
    }
    const [a0, a1] = p.span;
    include(...polar(p.centre, p.r, a0));
    include(...polar(p.centre, p.r, a1));
    for (let deg = -360; deg <= 720; deg += 90) {
      if (deg >= a0 && deg <= a1) include(...polar(p.centre, p.r, deg));
    }
  }

  return {
    minX: minX - half,
    minY: minY - half,
    maxX: maxX + half,
    maxY: maxY + half,
  };
}

export function glyphCentre(strokeWidth = GLYPH_STROKE) {
  const b = glyphStrokedBounds(strokeWidth);
  return { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 };
}
