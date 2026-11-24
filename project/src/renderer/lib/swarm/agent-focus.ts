import { boundedTail, stringBytes } from '../byte-budget';
import { isSwarmDebugEnabled, SWARM_DEBUG_BUILD } from './debug-log';

const TOOL_RE = /\b(?:Read|Edit|Write|Update|Create|MultiEdit|NotebookEdit|View|Open|Cat|read_files?|editor|write_to_file|replace_in_file)\s*\(\s*([^()\n]{1,1000}?)\s*\)/gi;
const TOOL_OPEN_RE = /\b(?:Read|Edit|Write|Update|Create|MultiEdit|NotebookEdit|View|Open|Cat|read_files?|editor|write_to_file|replace_in_file)\s*\(/i;
const SHELL_RE = /\b(?:cat|head|tail|less|code|nano|vim|type|Get-Content|gc)\s+(?:-\S+\s+)*(?:["']([^"'\n]{2,1000})["']|([^\s"'|>&;]{2,300}))/g;
const BARE_RE = /(?<![\w/\\.-])((?:[A-Za-z]:[\\/])?(?:[\w.-]+[\\/])*[\w.-]+\.(?:[a-z0-9]{1,8}))(?![\w/\\-])/gi;
const NOT_FILE = /^(?:https?:|www\.|node_modules$|\d+(?:\.\d+)+$)/i;
const INTERNAL_PATH_RE = /(?:^|[\\/])(?:\.spalecontestmemory|\.spalecontest|\.opencode|\.claude|\.agents|\.git|node_modules)(?:[\\/]|$)/i;
const CODE_EXT = /\.(?:tsx?|jsx?|mjs|cjs|json|md|txt|rs|toml|ya?ml|css|scss|html?|py|go|java|kt|swift|c|h|cpp|hpp|cs|rb|php|sh|ps1|bat|sql|xml|svg|env|lock|gradle|properties|ini|cfg|conf|csv|log|prisma|graphql|vue|svelte|astro)$/i;

export interface AgentFocusTarget {
  path: string;
  at: number;
  line?: number;
  column?: number;
  source: 'tool' | 'mention';
  writing?: boolean;
  excerpt?: string;
}

export function focusCoordinates(text: string, offset: number | null): { line: number; column: number } | null {
  if (offset === null || !Number.isSafeInteger(offset) || offset < 0 || offset > text.length) return null;
  const prefix = text.slice(0, offset);
  const lastBreak = prefix.lastIndexOf('\n');
  return { line: prefix.split('\n').length, column: offset - lastBreak };
}

function cleanFile(raw: string): string {
  return raw.trim().replace(/^\.\.\.[\\/](?=[A-Za-z]:[\\/])/, '').replace(/^["'`]+|["'`,:;]+$/g, '')
    .replace(/(?:#L\d+(?:C\d+)?|:\d+(?::\d+)?)$/i, '')
    .replace(/\\\\/g, '\\');
}

function candidate(raw: string, explicit = false): string | null {
  const p = cleanFile(raw);
  return p && !/[\\/]$/.test(p) && !NOT_FILE.test(p) && !/^(?:a|an|and|the|file|files|line|lines|to|from|all|each|this|that|these|those|new|next|existing|following|your|some|only)$/i.test(p) && (CODE_EXT.test(p)
    || (explicit && /^[\w./\\ :+@-]+$/.test(p) && /[A-Za-z_]/.test(p))) ? p : null;
}

export function pathsInLine(line: string): string[] {
  const out: string[] = [];
  const push = (raw: string, explicit = false) => {
    const p = candidate(raw, explicit);
    if (!p) return;
    if (!out.includes(p)) out.push(p);
  };
  for (const m of line.matchAll(TOOL_RE)) push(m[1].split(/,\s*(?:(?:offset|limit|line|start_line|end_line|column)\b|["']?(?:offset|limit|line|start_line|end_line|column)["']?\s*:)/i)[0].replace(/\s{2,}/g, ''), true);
  for (const m of line.matchAll(/["']?(?:file_path|filePath|notebook_path|path)["']?\s*[:=]\s*["']([^"'\n]+)["']/g)) push(m[1], true);
  for (const m of line.matchAll(SHELL_RE)) push(m[1] ?? m[2], true);
  if (!out.length) for (const m of line.matchAll(/\b(?:Read|Edit|Write|Update|Create|read_file|write_to_file|replace_in_file)\s+(?:["'`]([^"'`\n]+)["'`]|([^\s()[\]{}<>|,;]+))/gi)) push(m[1] ?? m[2], true);
  if (out.length === 0) for (const m of line.matchAll(BARE_RE)) push(m[1]);
  return out;
}

export function guessAgentFile(lines: readonly string[], root: string, depth = 80): string | null {
  return guessAgentLocation(lines, root, depth)?.path ?? null;
}

function locationInLine(line: string, previous: AgentFocusTarget | null): AgentFocusTarget | null {
  const found = pathsInLine(line).filter((p) => !INTERNAL_PATH_RE.test(p));
  if (found.length) {
    const path = found[found.length - 1];
    const tool = /\b(?:read|edit|write|update|create|multiedit|notebookedit|view|open|cat|Get-Content|head|tail|less|read_files?|editor|write_to_file|replace_in_file|apply_patch)\b/i.test(line)
      || /^[\s│┃]*\*{3}\s+(?:Update|Add) File:/.test(line)
      || /["']?(?:file_path|filePath|notebook_path)["']?\s*[:=]/.test(line);
    const normalized = line.replace(/\\\\/g, '\\');
    const pathAt = normalized.lastIndexOf(path);
    const suffix = pathAt < 0 ? '' : normalized.slice(pathAt + path.length);
    const coordinates = /^(?::(\d+)(?::(\d+))?|#L(\d+)(?:C(\d+))?)/i.exec(suffix);
    const option = /\b(?:offset|start_line|startLine|line)(?:["']?\s*[:=]\s*|\s+)(\d+)/i.exec(line);
    const column = /\b(?:column|col)(?:["']?\s*[:=]\s*|\s+)(\d+)/i.exec(line);
    const reportedLine = Number(coordinates?.[1] ?? coordinates?.[3] ?? option?.[1]);
    const reportedColumn = Number(coordinates?.[2] ?? coordinates?.[4] ?? column?.[1]);
    const retained = previous?.path === path && tool ? previous : null;
    return { path, at: 0, source: tool ? 'tool' : 'mention',
      writing: /\b(?:Edit|Write|Update|Create|MultiEdit|NotebookEdit|editor|write_to_file|replace_in_file|apply_patch)\b/i.test(line),
      ...(reportedLine > 0 ? { line: reportedLine } : retained?.line ? { line: retained.line } : {}),
      ...(reportedColumn > 0 ? { column: reportedColumn } : !reportedLine && retained?.column ? { column: retained.column } : {}) };
  }
  if (!previous || previous.source !== 'tool') return null;
  const added = /^[\s│┃]*(\d+)\s+\+\s?(\S.*)/.exec(line);
  if (added) return { ...previous, line: Number(added[1]), column: undefined, excerpt: added[2].trimEnd(), writing: true };
  const hunk = /@@\s+-\d+(?:,\d+)?\s+\+(\d+)(?:,\d+)?\s+@@/.exec(line);
  const numbered = /^[\s│┃]*(?:[+ ]\s*)?(\d+)\s*(?:[│┃|→]|[+-]\s)/.exec(line);
  const lineNumber = Number(hunk?.[1] ?? numbered?.[1]);
  return lineNumber > 0 ? { ...previous, line: lineNumber, column: lineNumber === previous.line ? previous.column : undefined } : null;
}

export function guessAgentLocation(lines: readonly string[], root: string, depth = 80, toolsOnly = false): AgentFocusTarget | null {
  let target: AgentFocusTarget | null = null;
  let context: AgentFocusTarget | null = null;
  let wrappedTool = '';
  for (const raw of depth > 0 ? lines.slice(-depth) : []) {
    const line = wrappedTool && !TOOL_OPEN_RE.test(raw) ? wrappedTool + raw.trimStart() : raw;
    if (TOOL_OPEN_RE.test(line) && !line.includes(')')) { wrappedTool = line.slice(-2000); continue; }
    wrappedTool = '';
    const paths = pathsInLine(line);
    if (paths.length && paths.every(path => INTERNAL_PATH_RE.test(path))) { context = null; continue; }
    if (toolsOnly && paths.length && !/^[\s│┃*⏺→●]*(?:(?:Read|Edit|Write|Update|Create|MultiEdit|NotebookEdit|View|Open|read_files?|editor|write_to_file|replace_in_file|Bash|Shell|exec_command)\b|(?:(?:\$|>|PS [^>\n]*>)\s*)?(?:cat|head|tail|less|Get-Content|gc)\s)/i.test(line)) continue;
    const next = locationInLine(line, context);
    if (next) { context = next; target = next; }
  }
  return target ? { ...target, path: isAbsolute(target.path) ? target.path : join(root, target.path) } : null;
}

function sameLocation(a: AgentFocusTarget | null, b: AgentFocusTarget | null): boolean {
  return a?.path === b?.path && a?.line === b?.line && a?.column === b?.column && a?.source === b?.source && a?.excerpt === b?.excerpt && a?.writing === b?.writing;
}

function isAbsolute(p: string): boolean { return /^[A-Za-z]:[\\/]/.test(p) || p.startsWith('/') || p.startsWith('\\\\'); }
function join(root: string, rel: string): string {
  if (!root) return rel;
  const sep = root.includes('\\') ? '\\' : '/';
  const r = root.replace(/[\\/]+$/, '');
  return r + sep + rel.replace(/^[.][\\/]/, '').replace(/[\\/]/g, sep);
}


const RING_KEEP = 200;
interface FocusRing { lines: string[]; partial: string; toolPartial: string; target: AgentFocusTarget | null; context: AgentFocusTarget | null }
const rings = new Map<string, FocusRing>();
const screens = new Map<string, Set<object>>();
const screenListeners = new Map<string, Set<() => void>>();
const locationListeners = new Set<(sessionId: string) => void>();

export function subscribeAgentLocations(listener: (sessionId: string) => void): () => void {
  locationListeners.add(listener);
  return () => { locationListeners.delete(listener); };
}

function publishLocation(sessionId: string, previous: AgentFocusTarget | null): void {
  const target = rings.get(sessionId)?.target ?? null;
  if (sameLocation(previous, target) && previous?.at === target?.at) return;
  for (const listener of locationListeners) listener(sessionId);
}

export interface FocusAgent {
  sessionId: string;
  root: string;
  label: string;
  accent: string;
  active: boolean;
}

export function resolveFocusAgent(
  agents: readonly FocusAgent[], locations: ReadonlyMap<string, AgentFocusTarget>,
  selected: string | null, mode: 'pinned' | 'writer', paused: boolean, since = 0,
): string | null {
  if (paused) return null;
  if (selected && agents.some(agent => agent.sessionId === selected)) return selected;
  if (mode !== 'writer') return null;
  let best: FocusAgent | undefined;
  let newest = since;
  for (const agent of agents) {
    if (!agent.active) continue;
    const target = locations.get(agent.sessionId);
    if (target && target.at > newest) { best = agent; newest = target.at; }
  }
  return best?.sessionId ?? null;
}

type FocusResolution = {
  mode: 'global' | 'pinned';
  outcome: 'writer' | 'reader' | 'pinned' | 'waiting' | 'paused';
  location: 'tool' | 'save' | 'none';
};
const focusCounts: Record<string, number> = {};
const focusEvents: FocusResolution[] = [];
export function recordFocusResolution(event: FocusResolution): void {
  if (!SWARM_DEBUG_BUILD || !isSwarmDebugEnabled()) return;
  if (!['global', 'pinned'].includes(event.mode) || !['writer', 'reader', 'pinned', 'waiting', 'paused'].includes(event.outcome)
    || !['tool', 'save', 'none'].includes(event.location)) return;
  const safe = { mode: event.mode, outcome: event.outcome, location: event.location };
  const key = `${safe.mode}:${safe.outcome}:${safe.location}`;
  focusCounts[key] = (focusCounts[key] ?? 0) + 1;
  focusEvents.push(safe);
  if (focusEvents.length > 40) focusEvents.shift();
  console.info('[focus-debug]', safe);
}

export function focusResolutionDiagnostics(): { counts: Record<string, number>; events: FocusResolution[] } {
  return SWARM_DEBUG_BUILD ? { counts: { ...focusCounts }, events: focusEvents.map(event => ({ ...event })) } : { counts: {}, events: [] };
}

export function acquireTerminalScreen(sessionId: string): () => void {
  const owners = screens.get(sessionId) ?? new Set<object>();
  const owner = {};
  owners.add(owner);
  screens.set(sessionId, owners);
  return () => {
    owners.delete(owner);
    if (!owners.size && screens.get(sessionId) === owners) screens.delete(sessionId);
  };
}

export function recordTerminalScreen(sessionId: string, lines: string[], now = Date.now()): void {
  const previous = rings.get(sessionId)?.target ?? null;
  const parsed = guessAgentLocation(lines, '', RING_KEEP, true);
  const next = parsed?.source === 'tool' ? parsed : null;
  const target = next ? { ...next, at: sameLocation(previous, next) ? previous!.at : now } : previous;
  rings.set(sessionId, { lines: boundedTail(lines, RING_KEEP, 256 * 1024, stringBytes), partial: '', toolPartial: '', target, context: target });
  publishLocation(sessionId, previous);
  for (const listener of screenListeners.get(sessionId) ?? []) listener();
}
let installed: (() => void) | null = null;

export function recordTerminalLines(sessionId: string, chunk: string, now = Date.now()): void {
  let r = rings.get(sessionId);
  if (!r) { r = { lines: [], partial: '', toolPartial: '', target: null, context: null }; rings.set(sessionId, r); }
  const previous = r.target;
  feedRing(r, chunk, now);
  publishLocation(sessionId, previous);
}

function feedRing(r: FocusRing, chunk: string, now: number): void {
  r.partial += chunk.replace(/\r\n?/g, '\n');
  const parts = r.partial.split('\n');
  r.partial = parts.pop() ?? '';
  const observe = (raw: string, complete: boolean) => {
    const line = r.toolPartial && !TOOL_OPEN_RE.test(raw) ? r.toolPartial + raw.trimStart() : raw;
    if (TOOL_OPEN_RE.test(line) && !line.includes(')')) {
      if (complete) r.toolPartial = line.slice(-2000);
      return;
    }
    if (complete) r.toolPartial = '';
    const paths = pathsInLine(line);
    if (paths.length && paths.every(path => INTERNAL_PATH_RE.test(path))) { r.context = null; return; }
    const next = locationInLine(line, r.context);
    if (next) r.context = next;
    if (next && !sameLocation(next, r.target)) r.target = { ...next, at: now };
  };
  for (const raw of parts) {
    const line = raw.trim();
    if (!line) continue;
    r.lines.push(line.slice(0, 1000));
    observe(line, true);
  }
  if (r.partial) observe(r.partial, false);
  if (r.partial.length > 16_384) r.partial = r.partial.slice(-8_192);
  r.lines = boundedTail(r.lines, RING_KEEP, 256 * 1024, stringBytes);
}

export function recentAgentTarget(sessionId: string, root: string): AgentFocusTarget | null {
  const target = rings.get(sessionId)?.target;
  return target ? { ...target, path: isAbsolute(target.path) ? target.path : join(root, target.path) } : null;
}

export function recentTerminalLines(sessionId: string): string[] {
  const r = rings.get(sessionId);
  return r ? r.lines.slice(-RING_KEEP) : [];
}

export function forgetTerminalLines(sessionId: string): void {
  const previous = rings.get(sessionId)?.target ?? null;
  rings.delete(sessionId); screens.delete(sessionId);
  publishLocation(sessionId, previous);
}

export function installAgentFocusRecorder(
  subscribe: (listener: (id: string, data: string) => void) => () => void,
  strip: (data: string) => string,
): void {
  if (installed) return;
  installed = subscribe((id, data) => { if (!screens.has(id)) recordTerminalLines(id, strip(data)); });
}

export function watchAgentFocus(
  sessionId: string,
  root: string,
  subscribe: (sessionId: string, listener: (data: string) => void) => () => void,
  strip: (data: string) => string,
  cb: (path: string) => void,
  seed: readonly string[] = [],
): () => void {
  let last: string | null = null;
  return watchAgentLocation(sessionId, root, subscribe, strip, (target) => {
    if (target.path !== last) { last = target.path; cb(target.path); }
  }, seed);
}

export function watchAgentLocation(
  sessionId: string, root: string,
  subscribe: (sessionId: string, listener: (data: string) => void) => () => void,
  strip: (data: string) => string, cb: (target: AgentFocusTarget) => void,
  seed: readonly string[] = [],
): () => void {
  const shared = rings.get(sessionId);
  const initial = shared?.target ?? guessAgentLocation(seed, root);
  const ring: FocusRing = { lines: [], partial: shared?.partial ?? '', toolPartial: shared?.toolPartial ?? '',
    target: initial, context: shared ? shared.context : initial };
  let last: AgentFocusTarget | null = null;
  const publish = () => {
    const target = ring.target;
    if (!target || sameLocation(target, last)) return;
    last = target;
    cb({ ...target, path: isAbsolute(target.path) ? target.path : join(root, target.path) });
  };
  publish();
  const fromScreen = () => {
    const shared = rings.get(sessionId);
    ring.target = shared?.target ?? null;
    ring.context = shared?.context ?? null;
    ring.partial = shared?.partial ?? '';
    ring.toolPartial = shared?.toolPartial ?? '';
    publish();
  };
  const listeners = screenListeners.get(sessionId) ?? new Set<() => void>();
  listeners.add(fromScreen);
  screenListeners.set(sessionId, listeners);
  const unsubscribe = subscribe(sessionId, (data) => { if (!screens.has(sessionId)) { feedRing(ring, strip(data), Date.now()); publish(); } });
  return () => { unsubscribe(); listeners.delete(fromScreen); if (!listeners.size) screenListeners.delete(sessionId); };
}

if (SWARM_DEBUG_BUILD && typeof window !== 'undefined') {
  (window as unknown as { __spaleFocus?: unknown }).__spaleFocus = { recentTerminalLines, recentAgentTarget, guessAgentFile, guessAgentLocation, pathsInLine, ringIds: () => [...rings.keys()].map((k) => [k, rings.get(k)?.lines.length ?? 0]), record: recordTerminalLines };
  (window as unknown as { __spaleFocusDiagnostics?: unknown }).__spaleFocusDiagnostics = focusResolutionDiagnostics;
}

export function focusCacheBytes(): number {
  let bytes = 0;
  for (const ring of rings.values()) {
    bytes += stringBytes(ring.partial) + stringBytes(ring.toolPartial);
    for (const line of ring.lines) bytes += stringBytes(line);
  }
  return bytes;
}
