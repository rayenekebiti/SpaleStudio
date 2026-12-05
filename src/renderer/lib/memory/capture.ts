import type { MemoryCaptureKind, MemoryCapturePayload, MemoryMcpEnsured } from '../../../shared/types';
import { AGENT_CLIS } from '../../../shared/agent-clis';


export const MEMORY_CAPTURE_KINDS: readonly MemoryCaptureKind[] = [
  'tile-open', 'tile-close', 'tile-cwd', 'note',
  'swarm-start', 'swarm-task', 'swarm-done',
];

export const MEMORY_HOOK_KINDS: readonly string[] = [
  'session-start', 'prompt', 'stop', 'stop-failure',
  'session-end', 'subagent-start', 'subagent-stop', 'notification',
];

const ALLOWED = new Set<string>(MEMORY_CAPTURE_KINDS);

function folderKey(cwd: string): string {
  return cwd.trim().replace(/[\\/]+$/, '').toLowerCase();
}


const tiles = new Map<string, { folder: string; agent: string }>();
const closedTiles = new Set<string>();

const sessionKey = (session?: string): string => (session ?? '').trim();

export function tileHasMoved(session: string | undefined, cwd: string, lastKnown?: string): boolean {
  const key = folderKey(cwd ?? '');
  if (!key) return false;
  const id = sessionKey(session);
  const seen = (id ? tiles.get(id)?.folder : '') || folderKey(lastKnown ?? '');
  if (!seen) return true;
  return seen !== key;
}

export function rememberTile(session: string | undefined, cwd: string, agent?: string): void {
  const id = sessionKey(session);
  if (!id) return;
  const known = tiles.get(id);
  tiles.set(id, { folder: folderKey(cwd), agent: known?.agent || (agent ?? '').trim() });
}

export function tileAgent(session: string | undefined): string {
  return tiles.get(sessionKey(session))?.agent ?? '';
}

export function resetMemoryTileGuards(): void {
  tiles.clear();
  closedTiles.clear();
}

export function captureMemory(kind: MemoryCaptureKind, payload: MemoryCapturePayload): void {
  if (!ALLOWED.has(kind)) {
    console.warn('[memory] refusing to capture', kind, '— that kind belongs to the shell hook listener');
    return;
  }
  const cwd = (payload.cwd ?? '').trim();
  if (!cwd) return;

  const id = sessionKey(payload.session);
  if (id) {
    if (kind === 'tile-close') {
      if (closedTiles.has(id)) return;
      closedTiles.add(id);
      tiles.delete(id);
    } else if (kind === 'tile-open') {
      closedTiles.delete(id);
      tiles.set(id, { folder: folderKey(cwd), agent: (payload.agent ?? '').trim() });
    } else if (kind === 'tile-cwd') {
      const known = tiles.get(id);
      tiles.set(id, { folder: folderKey(cwd), agent: known?.agent ?? (payload.agent ?? '').trim() });
    }
  }

  const bridge = typeof window === 'undefined' ? undefined : window.spalestudio;
  if (!bridge?.memoryCapture) return;
  try {
    void bridge.memoryCapture(kind, { ...payload, cwd }).catch((err: unknown) => {
      console.warn('[memory] could not record', kind, err);
    });
  } catch (err) {
    console.warn('[memory] could not record', kind, err);
  }
}


export const MEMORY_MCP_CLIS: readonly string[] = ['claude', 'codex', 'opencode', 'kimi', 'custom'];

export const MEMORY_MCP_CUSTOM = 'custom';

export function resolveMemoryMcpCli(cli: string | undefined | null): string | null {
  const which = (cli ?? '').trim().toLowerCase();
  if (!which) return null;
  if (MEMORY_MCP_CLIS.includes(which)) return which;
  if (AGENT_CLIS.some((a) => a.id === which || a.bin === which)) return null;
  return MEMORY_MCP_CUSTOM;
}

const ensured = new Map<string, Promise<MemoryMcpEnsured | null>>();
const refused = new Set<string>();

function ensureKey(cwd: string, cli: string): string {
  return `${folderKey(cwd)}::${cli.trim().toLowerCase() || 'all'}`;
}

export function memoryMcpAlreadyEnsured(cwd: string, cli: string): boolean {
  const which = resolveMemoryMcpCli(cli);
  return which !== null && ensured.has(ensureKey(cwd, which));
}

export function resetMemoryMcpGuard(): void {
  ensured.clear();
  refused.clear();
}

export async function ensureMemoryMcp(cwd: string | undefined, cli: string | undefined): Promise<MemoryMcpEnsured | null> {
  const folder = (cwd ?? '').trim();
  const which = resolveMemoryMcpCli(cli);
  if (!folder || !which) return null;
  const bridge = typeof window === 'undefined' ? undefined : window.spalestudio;
  if (!bridge?.memoryMcpEnsure) return null;

  const key = ensureKey(folder, which);
  const already = ensured.get(key);
  if (already) return already;

  const run = (async (): Promise<MemoryMcpEnsured | null> => {
    try {
      const res = await bridge.memoryMcpEnsure(folder, which);
      if (!res?.ok) {
        ensured.delete(key);
        const sentence = (res?.error ?? '').trim();
        console.warn('[memory] the memory server was not written for', which, 'in', folder, sentence || '(no reason given)');
        if (sentence && !refused.has(folderKey(folder))) {
          refused.add(folderKey(folder));
          const { useToastStore } = await import('../../stores/toast-store');
          useToastStore.getState().addToast('info', sentence);
        }
        return res ?? null;
      }
      if (res.note) console.warn('[memory]', res.note);
      return res;
    } catch (err) {
      ensured.delete(key);
      console.warn('[memory] could not point', which, 'at the memory server', err);
      return null;
    }
  })();

  ensured.set(key, run);
  return run;
}
