import type {
  PresenceConfidence, PresenceIngestResult, PresenceSignal, ToolEdit,
} from './types';
import { MUTATING_TOOLS } from './types';


export function normPath(p: string): string {
  return p.replace(/\//g, '\\').replace(/\\{2,}/g, '\\').replace(/\\+$/, '').toLowerCase();
}

export function samePath(a: string, b: string): boolean {
  return !!a && !!b && normPath(a) === normPath(b);
}

export function isInside(root: string, path: string): boolean {
  const r = normPath(root);
  const p = normPath(path);
  return p.length > r.length && p.startsWith(r) && p[r.length] === '\\';
}

export function parentDir(path: string): string {
  const at = Math.max(path.lastIndexOf('\\'), path.lastIndexOf('/'));
  return at > 0 ? path.slice(0, at) : '';
}


export function bareAgentId(stamped: string): string {
  const dot = stamped.indexOf('.');
  return dot < 0 ? stamped : stamped.slice(0, dot);
}


export function toolFilePath(event: Record<string, unknown>): string | null {
  const input = event?.observation_tool_input ?? event?.tool_input;
  if (!input || typeof input !== 'object') return null;
  const rec = input as Record<string, unknown>;
  for (const key of ['file_path', 'notebook_path']) {
    const v = rec[key];
    if (typeof v === 'string' && v.trim()) return v.trim();
  }
  return null;
}

function toolEditOf(tool: string, event: Record<string, unknown>): ToolEdit | undefined {
  const input = (event?.observation_tool_input ?? event?.tool_input ?? {}) as Record<string, unknown>;
  const str = (v: unknown): string => (typeof v === 'string' ? v : '');
  if (tool === 'Write') return { tool: 'Write', insertedLength: typeof input.content === 'string' ? input.content.length : undefined };
  if (tool === 'Edit') return { tool: 'Edit', inserted: str(input.new_string) };
  if (tool === 'NotebookEdit') return { tool: 'NotebookEdit', inserted: str(input.new_source) };
  if (tool === 'MultiEdit') {
    const edits = Array.isArray(input.edits) ? input.edits : [];
    return {
      tool: 'MultiEdit',
      inserted: edits.map((e) => str((e as Record<string, unknown>)?.new_string)),
    };
  }
  return undefined;
}

export function hookSignal(
  stampedAgentId: string,
  event: Record<string, unknown>,
  now: number,
): PresenceSignal | null {
  const name = String(event?.hook_event_name ?? '');
  const tool = String(event?.observation_tool_name ?? event?.tool_name ?? '');
  const read = tool === 'Read' && (name === 'PreToolUse' || name === 'PostToolUse');
  if (!read && (name !== 'PostToolUse' || !(MUTATING_TOOLS as readonly string[]).includes(tool))) return null;
  if (event.is_error === true || event.error != null) return null;
  const path = toolFilePath(event);
  const agentId = bareAgentId(String(stampedAgentId ?? ''));
  if (!path || !agentId) return null;
  return {
    agentId,
    path,
    at: now,
    kind: read ? 'read' : tool === 'Write' ? 'write' : 'edit',
    fidelity: 'exact',
    source: 'hook',
    confidence: 'certain',
    edit: read ? undefined : toolEditOf(tool, event),
  };
}

export function isTurnEndHook(event: Record<string, unknown>): boolean {
  const name = String(event?.hook_event_name ?? '');
  return name === 'Stop' || name === 'SessionEnd' || name === 'StopFailure' || name === 'Interrupt';
}


export interface PresenceTile {
  agentId: string;
  cwd: string;
}

export interface PresenceTask {
  agentId: string;
  ownedFiles: readonly string[];
  mentions?: readonly string[];
  working?: boolean;
}

export interface RecentHook {
  agentId: string;
  path: string;
  at: number;
}

export const HOOK_MATCH_MS = 2_500;

export interface AttributionInput {
  path: string;
  at: number;
  hooks: readonly RecentHook[];
  tiles: readonly PresenceTile[];
  tasks: readonly PresenceTask[];
}

export interface Attribution {
  agentId: string | null;
  confidence: PresenceConfidence;
}

function baseOf(path: string): string {
  const i = Math.max(path.lastIndexOf('\\'), path.lastIndexOf('/'));
  return i >= 0 ? path.slice(i + 1) : path;
}

function taskOwns(task: PresenceTask, path: string): boolean {
  const p = normPath(path);
  for (const raw of task.ownedFiles) {
    const owned = normPath(raw ?? '');
    if (!owned) continue;
    if (/[\\/]$/.test(raw)) {
      const directory = owned.replace(/[\\/]+$/, '');
      if (directory && (p.startsWith(directory + '\\') || p.includes('\\' + directory + '\\'))) return true;
      continue;
    }
    if (p === owned) return true;
    if (p.length > owned.length && p.endsWith(owned) && p[p.length - owned.length - 1] === '\\') return true;
  }
  return false;
}

export function attribute(input: AttributionInput): Attribution {
  let best: RecentHook | null = null;
  for (const h of input.hooks) {
    if (!samePath(h.path, input.path)) continue;
    if (Math.abs(h.at - input.at) > HOOK_MATCH_MS) continue;
    if (!best || Math.abs(h.at - input.at) < Math.abs(best.at - input.at)) best = h;
  }
  if (best) return { agentId: best.agentId, confidence: 'certain' };

  const inFolder = input.tiles.filter((t) => t.cwd && isInside(t.cwd, input.path));
  const tileIds = new Set(inFolder.map((t) => t.agentId));
  if (tileIds.size === 1) return { agentId: [...tileIds][0], confidence: 'likely' };

  const owners = new Set(input.tasks.filter((t) => t.agentId && taskOwns(t, input.path)).map((t) => t.agentId));
  if (owners.size === 1) return { agentId: [...owners][0], confidence: 'likely' };

  const base = baseOf(input.path).toLowerCase();
  if (base) {
    const named = new Set(input.tasks.filter((t) => t.agentId && (t.mentions ?? []).some((m) =>
      /[\\/]/.test(m) ? taskOwns({ agentId: t.agentId, ownedFiles: [m] }, input.path) : m.toLowerCase() === base)).map((t) => t.agentId));
    if (named.size === 1) return { agentId: [...named][0], confidence: 'likely' };
  }

  const working = new Set(input.tasks.filter((t) => t.agentId && t.working).map((t) => t.agentId));
  if (working.size === 1) return { agentId: [...working][0], confidence: 'likely' };

  return { agentId: null, confidence: 'unattributed' };
}


export interface TreeFileEvent {
  watchId: string;
  path: string;
  at: number;
  kind: string;
  dropped?: number;
}

export function treeFileSignal(
  ev: TreeFileEvent,
  ctx: { hooks: readonly RecentHook[]; tiles: readonly PresenceTile[]; tasks: readonly PresenceTask[] },
): PresenceIngestResult {
  if (ev?.kind === 'overflow') {
    return { kind: 'overflow', dropped: Math.max(0, Number(ev.dropped) || 0), at: ev.at };
  }
  if (!ev?.path) return null;
  if (ev.kind === 'remove' || ev.kind === 'rename') {
    if (ev.kind === 'rename'
      && attribute({ path: ev.path, at: ev.at, hooks: ctx.hooks, tiles: [], tasks: [] }).confidence === 'certain') {
      return null;
    }
    return {
      agentId: null, path: ev.path, at: ev.at, kind: 'gone',
      fidelity: 'folder', source: 'watch', confidence: 'unattributed',
    };
  }
  if (ev.kind !== 'modify' && ev.kind !== 'create') return null;
  const { agentId, confidence } = attribute({ path: ev.path, at: ev.at, ...ctx });
  if (confidence === 'certain') return null;
  return {
    agentId,
    path: ev.path,
    at: ev.at,
    kind: ev.kind === 'create' ? 'write' : 'edit',
    fidelity: 'save',
    source: 'watch',
    confidence,
  };
}
