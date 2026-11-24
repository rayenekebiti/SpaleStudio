import { swarmDebug } from './debug-log';

export type SwarmEvent =
  | { type: 'stuck'; workspaceId: string; agentId: string; label: string; taskId: string; strikes: number }
  | { type: 'wake'; workspaceId: string; agentId: string; label: string; why: 'mail' | 'task' | 'catch-up' | 'review' }
  | { type: 'respawn'; workspaceId: string; agentId: string; label: string; why: 'mail' | 'task' }
  | { type: 'start'; workspaceId: string; agentId: string; label: string; why: 'task' | 'mail' | 'review' }
  | { type: 'finish'; workspaceId: string; agentId: string; label: string }
  | { type: 'suppressed'; workspaceId: string; agentId: string; label: string; what: 'wake' | 'respawn' }
  | { type: 'preparing'; workspaceId: string; step: SwarmPrepareStep; state: 'start' | 'done' | 'failed'; agentId?: string; label?: string; detail?: string };

export type SwarmPrepareStep = 'folder' | 'trust' | 'memory' | 'spawn';

type Listener = (e: SwarmEvent) => void;

const listeners = new Set<Listener>();

export function onSwarmEvent(fn: Listener): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

export function emitSwarmEvent(e: SwarmEvent): void {
  swarmDebug('event', e, e.workspaceId);
  for (const fn of Array.from(listeners)) {
    try { fn(e); } catch (err) { console.warn('[swarm] event listener failed', e.type, err); }
  }
}
