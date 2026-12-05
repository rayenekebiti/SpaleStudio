import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { MemoryGraph as MemoryGraphData } from '../../../shared/types';


export const MAX_NOTES = 2000;

export const memoryGraphStyles = `
  .mg-root { flex: 1; position: relative; display: flex; min-width: 0; min-height: 0; overflow: hidden; background: var(--bg-primary); }
  .mg-canvas { flex: 1; position: relative; min-width: 0; min-height: 0; cursor: grab; touch-action: none; }
  .mg-canvas:active { cursor: grabbing; }
  .mg-canvas > canvas { display: block; }
  .mg-empty { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; font-size: 13px; color: var(--text-quaternary); }

  .mg-hud { position: absolute; top: 40px; left: 16px; right: 16px; display: flex; gap: 16px; min-width: 0; font-size: 12px; color: var(--text-quaternary); pointer-events: none; font-variant-numeric: tabular-nums; }
  .mg-count { flex-shrink: 0; }
  .mg-hovered { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--text-secondary); }

  .mg-tools { position: absolute; top: 8px; right: 14px; display: flex; align-items: center; gap: 10px; }
  .mg-tool { padding: 3px 10px; border: 1px solid var(--border-secondary); border-radius: var(--radius-sm, 6px); background: var(--bg-secondary); color: var(--text-secondary); font: inherit; font-size: 12px; cursor: pointer; transition: color var(--dur-fast) var(--ease-out), border-color var(--dur-fast) var(--ease-out); }
  .mg-tool:hover { color: var(--text-primary); border-color: var(--border-primary); }
  .mg-zoom { font-family: var(--font-mono); font-size: 12px; color: var(--text-quaternary); font-variant-numeric: tabular-nums; }

  .mg-legend { position: absolute; left: 16px; bottom: 14px; display: flex; flex-direction: column; gap: 5px; max-width: 40%; pointer-events: none; }
  .mg-legend-row { display: flex; align-items: center; gap: 8px; min-width: 0; font-size: 12px; color: var(--text-tertiary); }
  .mg-legend-row > span:last-child { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .mg-legend-rule { flex-shrink: 0; width: 16px; height: 2px; border-radius: 1px; background: var(--mg-tone, var(--text-tertiary)); }
`;

const EDGE_ALPHA = 0.55;

const LABEL_FROM = 0.85;
const LABEL_FULL = 1.25;

const LABEL_WIDTH = 150;
const LABEL_LINES = 3;

function wrapCanvasLabel(ctx: CanvasRenderingContext2D, title: string, room: number): string[] {
  if (ctx.measureText(title).width <= room) return [title];
  const out: string[] = [];
  let line = '';
  for (const word of title.split(/\s+/).filter(Boolean)) {
    const next = line ? `${line} ${word}` : word;
    if (ctx.measureText(next).width <= room) { line = next; continue; }
    if (line) out.push(line);
    let rest = word;
    while (ctx.measureText(rest).width > room && rest.length > 1) {
      let cut = rest.length;
      while (cut > 1 && ctx.measureText(rest.slice(0, cut)).width > room) cut--;
      out.push(rest.slice(0, cut));
      rest = rest.slice(cut);
    }
    line = rest;
  }
  if (line) out.push(line);
  if (out.length > LABEL_LINES) return [...out.slice(0, LABEL_LINES - 1), out.slice(LABEL_LINES - 1).join(' ')];
  return out;
}

const ZOOM_MIN = 0.15;
const ZOOM_MAX = 4;

const ALPHA_MIN = 0.008;
const ALPHA_DECAY = 0.976;
const SETTLE_TICKS = 420;

interface Node {
  id: string;
  title: string;
  hub: string;
  degree: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  pinned: boolean;
}

interface Edge { a: number; b: number }

interface Palette {
  edge: string;
  edgeLit: string;
  label: string;
  labelDim: string;
  hub: string[];
  family: string;
}

const HUB_TOKENS = ['--accent', '--info', '--success', '--text-secondary', '--text-quaternary', '--text-tertiary'];
const HUB_FALLBACK = ['#d4af56', '#3d6fc4', '#4caf7d', '#cccccc', '#888888', '#a6a6a6'];

function readPalette(el: HTMLElement): Palette {
  const s = getComputedStyle(el);
  const t = (name: string, fallback: string): string => s.getPropertyValue(name).trim() || fallback;
  return {
    edge: t('--text-quaternary', 'rgba(136,136,136,0.9)'),
    edgeLit: t('--accent', '#d4af56'),
    label: t('--text-secondary', '#cccccc'),
    labelDim: t('--text-quaternary', '#888888'),
    hub: HUB_TOKENS.map((name, i) => t(name, HUB_FALLBACK[i])),
    family: s.fontFamily || 'system-ui, sans-serif',
  };
}

function seedPoint(i: number, total: number, w: number, h: number): { x: number; y: number } {
  const a = i * 2.399963;
  const r = Math.sqrt(i / Math.max(1, total)) * Math.min(w, h) * 0.3;
  return { x: w / 2 + Math.cos(a) * r, y: h / 2 + Math.sin(a) * r };
}

function radiusOf(degree: number): number {
  return 3.2 + Math.min(11, Math.sqrt(degree) * 3.1);
}

export interface MemoryGraphViewProps {
  graph: MemoryGraphData;
  hubOrder: string[];
  hubName: (path: string) => string;
  activeId: string | null;
  onOpen: (id: string) => void;
  onSaveLayout: (hub: string, positions: Record<string, { x: number; y: number }>) => void;
}

export const MemoryGraphView: React.FC<MemoryGraphViewProps> = ({
  graph, hubOrder, hubName, activeId, onOpen, onSaveLayout,
}) => {
  const wrap = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);

  const nodes = useRef<Node[]>([]);
  const edges = useRef<Edge[]>([]);
  const byId = useRef<Map<string, number>>(new Map());
  const neighbours = useRef<Map<number, Set<number>>>(new Map());

  const view = useRef({ scale: 1, tx: 0, ty: 0 });
  const alpha = useRef(0);
  const frame = useRef(0);
  const palette = useRef<Palette | null>(null);
  const size = useRef({ w: 0, h: 0 });
  const hover = useRef<number | null>(null);
  const drag = useRef<{ node: number | null; startX: number; startY: number; moved: boolean } | null>(null);

  const [hoverTitle, setHoverTitle] = useState<string | null>(null);
  const [zoomLabel, setZoomLabel] = useState(1);

  const reduced = useMemo(
    () => typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true,
    [],
  );

  const capped = useMemo(() => graph.nodes.slice(0, MAX_NOTES), [graph.nodes]);
  const hubIndex = useMemo(() => {
    const m = new Map<string, number>();
    hubOrder.forEach((h, i) => m.set(h, i));
    return m;
  }, [hubOrder]);

  const linkCount = useMemo(() => {
    const kept = new Set(capped.map((n) => n.id));
    return graph.edges.filter((e) => kept.has(e.from) && kept.has(e.to) && e.from !== e.to).length;
  }, [capped, graph.edges]);

  const legend = useMemo(() => {
    const seen: string[] = [];
    for (const n of capped) if (!seen.includes(n.hub)) seen.push(n.hub);
    return seen.map((h) => ({ hub: h, name: hubName(h), tone: (hubIndex.get(h) ?? seen.indexOf(h)) % HUB_TOKENS.length }));
  }, [capped, hubIndex, hubName]);


  const draw = useCallback(() => {
    const cv = canvas.current;
    const pal = palette.current;
    if (!cv || !pal) return;
    const ctx = cv.getContext('2d');
    if (!ctx) return;
    const { w, h } = size.current;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const { scale, tx, ty } = view.current;
    const list = nodes.current;
    const focus = hover.current;
    const lit = focus == null ? null : neighbours.current.get(focus) ?? new Set<number>();
    const activeIdx = activeId != null ? byId.current.get(activeId) ?? null : null;

    ctx.save();
    ctx.translate(tx, ty);
    ctx.scale(scale, scale);

    ctx.lineWidth = 1 / scale;
    for (const e of edges.current) {
      const a = list[e.a];
      const b = list[e.b];
      if (!a || !b) continue;
      const isLit = focus != null && (e.a === focus || e.b === focus);
      if (focus != null && !isLit) {
        ctx.globalAlpha = 0.14;
        ctx.strokeStyle = pal.edge;
      } else if (isLit) {
        ctx.globalAlpha = 0.9;
        ctx.strokeStyle = pal.edgeLit;
        ctx.lineWidth = 1.6 / scale;
      } else {
        ctx.globalAlpha = EDGE_ALPHA;
        ctx.strokeStyle = pal.edge;
      }
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
      ctx.lineWidth = 1 / scale;
    }

    for (let i = 0; i < list.length; i++) {
      const n = list[i];
      const dim = focus != null && i !== focus && !lit?.has(i);
      const r = radiusOf(n.degree);
      ctx.globalAlpha = dim ? 0.16 : 1;
      ctx.fillStyle = pal.hub[(hubIndex.get(n.hub) ?? 0) % pal.hub.length];
      ctx.beginPath();
      ctx.arc(n.x, n.y, r, 0, Math.PI * 2);
      ctx.fill();
      if (i === activeIdx || i === focus) {
        ctx.globalAlpha = dim ? 0.2 : 0.75;
        ctx.strokeStyle = pal.edgeLit;
        ctx.lineWidth = 1.8 / scale;
        ctx.beginPath();
        ctx.arc(n.x, n.y, r + 4 / scale, 0, Math.PI * 2);
        ctx.stroke();
        ctx.lineWidth = 1 / scale;
      }
    }

    const labelAlpha = Math.max(0, Math.min(1, (scale - LABEL_FROM) / (LABEL_FULL - LABEL_FROM)));
    if (labelAlpha > 0.02) {
      const size12 = 12 / scale;
      ctx.font = `${size12}px ${pal.family}`;
      ctx.textBaseline = 'middle';
      const room = LABEL_WIDTH / scale;
      const step = size12 * 1.2;
      for (let i = 0; i < list.length; i++) {
        const n = list[i];
        const dim = focus != null && i !== focus && !lit?.has(i);
        const sx = n.x * scale + tx;
        const sy = n.y * scale + ty;
        if (sx < -160 || sy < -40 || sx > w + 160 || sy > h + 40) continue;
        ctx.globalAlpha = labelAlpha * (dim ? 0.12 : 1);
        ctx.fillStyle = dim ? pal.labelDim : pal.label;
        const lines = wrapCanvasLabel(ctx, n.title, room);
        const x = n.x + radiusOf(n.degree) + 5 / scale;
        const top = n.y - ((lines.length - 1) * step) / 2;
        for (let li = 0; li < lines.length; li++) ctx.fillText(lines[li], x, top + li * step);
      }
    }
    ctx.restore();
    ctx.globalAlpha = 1;
  }, [activeId, hubIndex]);


  const tick = useCallback(() => {
    const list = nodes.current;
    const n = list.length;
    if (n === 0) return;
    const a = alpha.current;
    const { w, h } = size.current;
    const cx = w / 2;
    const cy = h / 2;

    const CELL = 180;
    const grid = new Map<number, number[]>();
    const key = (gx: number, gy: number): number => gx * 100003 + gy;
    for (let i = 0; i < n; i++) {
      const gx = Math.floor(list[i].x / CELL);
      const gy = Math.floor(list[i].y / CELL);
      const k = key(gx, gy);
      const cell = grid.get(k);
      if (cell) cell.push(i); else grid.set(k, [i]);
    }
    for (let i = 0; i < n; i++) {
      const p = list[i];
      const gx = Math.floor(p.x / CELL);
      const gy = Math.floor(p.y / CELL);
      for (let ox = -1; ox <= 1; ox++) {
        for (let oy = -1; oy <= 1; oy++) {
          const cell = grid.get(key(gx + ox, gy + oy));
          if (!cell) continue;
          for (const j of cell) {
            if (j <= i) continue;
            const q = list[j];
            let dx = p.x - q.x;
            let dy = p.y - q.y;
            let d2 = dx * dx + dy * dy;
            if (d2 > CELL * CELL) continue;
            if (d2 < 0.01) {
              dx = (i % 7) - 3;
              dy = (j % 7) - 3;
              d2 = dx * dx + dy * dy || 1;
            }
            const force = (3400 * a) / Math.max(d2, 144);
            const fx = dx * force;
            const fy = dy * force;
            p.vx += fx; p.vy += fy;
            q.vx -= fx; q.vy -= fy;
          }
        }
      }
    }

    for (const e of edges.current) {
      const p = list[e.a];
      const q = list[e.b];
      if (!p || !q) continue;
      const dx = q.x - p.x;
      const dy = q.y - p.y;
      const d = Math.sqrt(dx * dx + dy * dy) || 1;
      const want = 92;
      const f = ((d - want) / d) * 0.075 * a;
      const fx = dx * f;
      const fy = dy * f;
      p.vx += fx; p.vy += fy;
      q.vx -= fx; q.vy -= fy;
    }

    for (let i = 0; i < n; i++) {
      const p = list[i];
      if (p.pinned) { p.vx = 0; p.vy = 0; continue; }
      p.vx += (cx - p.x) * 0.011 * a;
      p.vy += (cy - p.y) * 0.011 * a;
      p.vx *= 0.82;
      p.vy *= 0.82;
      p.vx = Math.max(-40, Math.min(40, p.vx));
      p.vy = Math.max(-40, Math.min(40, p.vy));
      p.x += p.vx;
      p.y += p.vy;
    }
    alpha.current = a * ALPHA_DECAY;
  }, []);

  const framed = useRef(false);
  const settled = useRef<() => void>(() => {});
  const fitRef = useRef<() => boolean>(() => false);

  const frameOnce = useCallback(() => {
    if (framed.current) return;
    if (fitRef.current()) framed.current = true;
  }, []);

  const run = useCallback(() => {
    if (frame.current) return;
    const step = (): void => {
      frame.current = 0;
      tick();
      draw();
      if (alpha.current > ALPHA_MIN) {
        frame.current = requestAnimationFrame(step);
      } else {
        frameOnce();
        settled.current();
      }
    };
    frame.current = requestAnimationFrame(step);
  }, [tick, draw, frameOnce]);

  const kick = useCallback((from = 0.9) => {
    if (reduced) {
      alpha.current = from;
      for (let i = 0; i < SETTLE_TICKS && alpha.current > ALPHA_MIN; i++) tick();
      alpha.current = 0;
      frameOnce();
      draw();
      settled.current();
      return;
    }
    alpha.current = from;
    run();
  }, [reduced, tick, draw, run, frameOnce]);


  useEffect(() => {
    const el = wrap.current;
    const cv = canvas.current;
    if (!el || !cv) return undefined;
    const measure = (): void => {
      const w = el.clientWidth;
      const h = el.clientHeight;
      if (w === size.current.w && h === size.current.h) return;
      size.current = { w, h };
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      cv.width = Math.max(1, Math.round(w * dpr));
      cv.height = Math.max(1, Math.round(h * dpr));
      cv.style.width = `${w}px`;
      cv.style.height = `${h}px`;
      draw();
    };
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    measure();
    return () => ro.disconnect();
  }, [draw]);

  useEffect(() => {
    const el = wrap.current;
    if (!el) return undefined;
    palette.current = readPalette(el);
    draw();
    const mo = new MutationObserver(() => {
      palette.current = readPalette(el);
      draw();
    });
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    return () => mo.disconnect();
  }, [draw]);

  useEffect(() => {
    const { w, h } = size.current;
    const kept = new Map(nodes.current.map((n) => [n.id, n]));
    const degree = new Map<string, number>();
    for (const e of graph.edges) {
      degree.set(e.from, (degree.get(e.from) ?? 0) + 1);
      degree.set(e.to, (degree.get(e.to) ?? 0) + 1);
    }
    const list: Node[] = capped.map((n, i) => {
      const before = kept.get(n.id);
      const seeded = seedPoint(i, capped.length, w || 800, h || 520);
      const saved = n.x != null && n.y != null;
      return {
        id: n.id,
        title: n.title,
        hub: n.hub,
        degree: degree.get(n.id) ?? 0,
        x: saved ? (n.x as number) : before?.x ?? seeded.x,
        y: saved ? (n.y as number) : before?.y ?? seeded.y,
        vx: 0,
        vy: 0,
        pinned: saved,
      };
    });
    const index = new Map<string, number>();
    list.forEach((n, i) => index.set(n.id, i));
    const links: Edge[] = [];
    const near = new Map<number, Set<number>>();
    for (const e of graph.edges) {
      const a = index.get(e.from);
      const b = index.get(e.to);
      if (a == null || b == null || a === b) continue;
      links.push({ a, b });
      if (!near.has(a)) near.set(a, new Set());
      if (!near.has(b)) near.set(b, new Set());
      near.get(a)!.add(b);
      near.get(b)!.add(a);
    }
    nodes.current = list;
    edges.current = links;
    byId.current = index;
    neighbours.current = near;
    kick(0.9);
  }, [capped, graph.edges, kick]);

  useEffect(() => () => {
    if (frame.current) cancelAnimationFrame(frame.current);
    frame.current = 0;
  }, []);


  const hit = useCallback((sx: number, sy: number): number | null => {
    const { scale, tx, ty } = view.current;
    const x = (sx - tx) / scale;
    const y = (sy - ty) / scale;
    const list = nodes.current;
    let best: number | null = null;
    let bestD = Infinity;
    for (let i = 0; i < list.length; i++) {
      const n = list[i];
      const dx = n.x - x;
      const dy = n.y - y;
      const d = dx * dx + dy * dy;
      const r = radiusOf(n.degree) + 6 / scale;
      if (d < r * r && d < bestD) { bestD = d; best = i; }
    }
    return best;
  }, []);

  const local = (e: React.PointerEvent | React.WheelEvent): { x: number; y: number } => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>): void => {
    if (e.button !== 0) return;
    const p = local(e);
    const node = hit(p.x, p.y);
    drag.current = { node, startX: p.x, startY: p.y, moved: false };
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>): void => {
    const p = local(e);
    const d = drag.current;
    if (!d) {
      const over = hit(p.x, p.y);
      if (over !== hover.current) {
        hover.current = over;
        setHoverTitle(over == null ? null : nodes.current[over]?.title ?? null);
        draw();
      }
      return;
    }
    const dx = p.x - d.startX;
    const dy = p.y - d.startY;
    if (!d.moved && Math.abs(dx) + Math.abs(dy) < 3) return;
    d.moved = true;
    if (d.node == null) {
      view.current.tx += dx;
      view.current.ty += dy;
    } else {
      const n = nodes.current[d.node];
      if (n) {
        n.x += dx / view.current.scale;
        n.y += dy / view.current.scale;
        n.vx = 0;
        n.vy = 0;
        n.pinned = true;
      }
    }
    d.startX = p.x;
    d.startY = p.y;
    draw();
  };

  const onPointerUp = (e: React.PointerEvent<HTMLDivElement>): void => {
    const d = drag.current;
    drag.current = null;
    if (!d) return;
    try { e.currentTarget.releasePointerCapture(e.pointerId); } catch { }
    if (!d.moved) {
      if (d.node != null) onOpen(nodes.current[d.node].id);
      return;
    }
    if (d.node == null) return;
    const moved = nodes.current[d.node];
    const positions: Record<string, { x: number; y: number }> = {};
    for (const n of nodes.current) {
      if (n.hub === moved.hub) positions[n.id] = { x: Math.round(n.x), y: Math.round(n.y) };
    }
    onSaveLayout(moved.hub, positions);
  };

  const onWheel = (e: React.WheelEvent<HTMLDivElement>): void => {
    const p = local(e);
    const v = view.current;
    const k = Math.exp(-e.deltaY * 0.0016);
    const next = Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, v.scale * k));
    const applied = next / v.scale;
    v.tx = p.x - (p.x - v.tx) * applied;
    v.ty = p.y - (p.y - v.ty) * applied;
    v.scale = next;
    setZoomLabel(next);
    draw();
  };

  const fit = useCallback((): boolean => {
    const list = nodes.current;
    const { w, h } = size.current;
    if (list.length === 0 || w === 0) return false;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const n of list) {
      minX = Math.min(minX, n.x); maxX = Math.max(maxX, n.x);
      minY = Math.min(minY, n.y); maxY = Math.max(maxY, n.y);
    }
    const pad = 60;
    const scale = Math.max(ZOOM_MIN, Math.min(ZOOM_MAX,
      Math.min((w - pad * 2) / Math.max(1, maxX - minX), (h - pad * 2) / Math.max(1, maxY - minY))));
    view.current.scale = scale;
    view.current.tx = w / 2 - ((minX + maxX) / 2) * scale;
    view.current.ty = h / 2 - ((minY + maxY) / 2) * scale;
    setZoomLabel(scale);
    draw();
    return true;
  }, [draw]);

  fitRef.current = fit;

  const rerun = useCallback(() => {
    for (const n of nodes.current) { n.pinned = false; n.vx = 0; n.vy = 0; }
    framed.current = false;
    settled.current = () => {
      settled.current = () => {};
      const byHub = new Map<string, Record<string, { x: number; y: number }>>();
      for (const n of nodes.current) {
        const at = byHub.get(n.hub) ?? {};
        at[n.id] = { x: Math.round(n.x), y: Math.round(n.y) };
        byHub.set(n.hub, at);
      }
      for (const [hub, positions] of byHub) onSaveLayout(hub, positions);
    };
    kick(0.9);
  }, [kick, onSaveLayout]);

  return (
    <div className="mg-root">
      <div
        className="mg-canvas"
        ref={wrap}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onPointerLeave={() => { if (hover.current != null) { hover.current = null; setHoverTitle(null); draw(); } }}
        onWheel={onWheel}
      >
        <canvas ref={canvas} />
        {capped.length === 0 && <div className="mg-empty">Nothing to draw yet</div>}
      </div>

      <div className="mg-hud">
        <span className="mg-count">{capped.length} memor{capped.length === 1 ? 'y' : 'ies'} · {linkCount} link{linkCount === 1 ? '' : 's'}</span>
        {graph.metadataPartial && <span className="mg-count" role="status" title="Derived link metadata is incomplete; original notes remain available.">Partial links</span>}
        {graph.nodes.length > MAX_NOTES && <span className="mg-count">showing the first {MAX_NOTES}</span>}
        {hoverTitle && <span className="mg-hovered">{hoverTitle}</span>}
      </div>

      <div className="mg-tools">
        <button type="button" className="mg-tool" onClick={rerun} title="Unpin every note and let the layout settle again">Re-run layout</button>
        <button type="button" className="mg-tool" onClick={() => { fit(); }}>Fit</button>
        <span className="mg-zoom">{Math.round(zoomLabel * 100)}%</span>
      </div>

      {legend.length > 1 && (
        <div className="mg-legend">
          {legend.map((l) => (
            <span key={l.hub} className="mg-legend-row" title={l.hub}>
              <span className="mg-legend-rule" style={{ ['--mg-tone' as string]: `var(${HUB_TOKENS[l.tone]}, var(--text-tertiary))` }} />
              <span>{l.name}</span>
            </span>
          ))}
        </div>
      )}
    </div>
  );
};
