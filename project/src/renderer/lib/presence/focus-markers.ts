import type { PresenceMark } from '../../stores/presence-store';
import type { AgentFocusTarget, FocusAgent } from '../swarm/agent-focus';
import type { EditorMarker } from './editor';
import { terminalOwnsFocus, targetOnFile, toolLocationOffset } from './follow-target';
import { tierAt } from './decay';

export function focusLocationMarkers(input: {
  saved: readonly EditorMarker[];
  marks: readonly PresenceMark[];
  agents: readonly FocusAgent[];
  locations: ReadonlyMap<string, AgentFocusTarget>;
  file: string | null;
  text: string | null;
  following: string | null;
  pinned: string | null;
  now: number;
}): EditorMarker[] {
  const { saved, marks, agents, locations, file, text, following, pinned, now } = input;
  const allowed = new Map(agents.filter(agent => agent.active && (!pinned || agent.sessionId === pinned)).map(agent => [agent.sessionId, agent]));
  const result = new Map(saved.filter(mark => allowed.has(mark.key) || (!pinned && mark.key.startsWith('anon:')))
    .map(mark => [mark.key, { ...mark, focused: mark.key === following }]));
  for (const [id, agent] of allowed) {
    const target = locations.get(id);
    const mark = marks.find(item => item.agentId === id);
    if (!target || !terminalOwnsFocus(mark, target)) continue;
    const prior = result.get(id);
    if (!targetOnFile(target, file)) { result.delete(id); continue; }
    if (text === null) continue;
    const pos = toolLocationOffset(text, target);
    if (prior?.pos !== null && prior?.pos !== undefined && mark && mark.at >= target.at) continue;
    if (pos === null && prior) continue;
    result.set(id, { key: id, label: agent.label, accent: agent.accent,
      pos, span: null, fidelity: 'save', at: target.at, tier: tierAt(target.at, now), focused: id === following,
      ...(target.line ? { location: { line: target.line, column: target.column } } : {}),
    });
  }
  return [...result.values()].sort((a, b) => a.key.localeCompare(b.key));
}

export function placeFocusFlags(items: readonly { key: string; left: number; top: number; width: number }[],
  viewport: { left: number; top: number; right: number; bottom: number }): Map<string, { left: number; top: number; visible: boolean }> {
  const height = 20, gap = 5;
  const placed: { left: number; top: number; width: number }[] = [];
  const result = new Map<string, { left: number; top: number; visible: boolean }>();
  for (const item of items) {
    const width = Math.min(item.width, Math.max(0, viewport.right - viewport.left));
    const clampX = (x: number) => Math.max(viewport.left, Math.min(viewport.right - width, x));
    const clampY = (y: number) => Math.max(viewport.top, Math.min(viewport.bottom - height, y));
    const left = clampX(item.left - 5), top = clampY(item.top - height - 3);
    const xs = [...new Set([left, ...placed.flatMap(p => [clampX(p.left + p.width + gap), clampX(p.left - width - gap)])])];
    const ys = [...new Set([top, ...placed.flatMap(p => [clampY(p.top + height + gap), clampY(p.top - height - gap)])])];
    let best: { left: number; top: number; score: number } | undefined;
    for (const y of ys) for (const x of xs) {
      if (placed.some(p => x < p.left + p.width + gap && x + width + gap > p.left && y < p.top + height + gap && y + height + gap > p.top)) continue;
      const score = Math.abs(x - left) + 2 * Math.abs(y - top);
      if (!best || score < best.score) best = { left: x, top: y, score };
    }
    result.set(item.key, { left: best?.left ?? left, top: best?.top ?? top, visible: !!best });
    if (best) placed.push({ left: best.left, top: best.top, width });
  }
  return result;
}
