import { useProjectStore } from '../../stores/project-store';
import { useOpenWorkspacesStore } from '../../stores/open-workspaces-store';


export const OPEN_MEMORY_NOTE_EVENT = 'spalestudio:open-memory-note';

export interface MemoryNoteRequest {
  targetTabId?: string;
  hub: string;
  title: string;
}

const pending = new Map<string, { projectId: string | undefined; request: MemoryNoteRequest }>();

export function openMemoryNote(hub: string, title: string, targetTabId?: string): void {
  const request: MemoryNoteRequest = { hub: (hub ?? '').trim(), title: (title ?? '').trim(), targetTabId };
  if (!request.hub || !request.title) return;
  const projectId = useProjectStore.getState().currentProject?.metadata.id;
  void useOpenWorkspacesStore.getState().routeToolWindow('memory', targetTabId).then(resolved => {
    if (!resolved || projectId !== useProjectStore.getState().currentProject?.metadata.id) return;
    const scoped = { ...request, targetTabId: resolved };
    pending.set(resolved, { projectId, request: scoped });
    if (pending.size > 256) pending.delete(pending.keys().next().value!);
    window.dispatchEvent(new CustomEvent(OPEN_MEMORY_NOTE_EVENT, { detail: scoped }));
  }).catch(error => console.warn('[memory] could not front SpaleMemory', error));
}

export function takePendingMemoryNote(instanceId = 'dock_spale_memory'): MemoryNoteRequest | null {
  const entry = pending.get(instanceId);
  pending.delete(instanceId);
  return entry?.projectId === useProjectStore.getState().currentProject?.metadata.id ? entry?.request ?? null : null;
}
