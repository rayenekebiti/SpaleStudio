export interface SwarmInputScope { workspaceId: string; swarmCreatedAt: number; projectId?: string | null; agentId: string }
const keyOf = (scope: SwarmInputScope) => JSON.stringify([scope.projectId ?? '', scope.workspaceId, scope.swarmCreatedAt, scope.agentId]);
const revisions = new Map<string, number>();
const listeners = new Map<string, Set<() => void>>();
export const swarmInputStopRevision = (scope: SwarmInputScope): number => revisions.get(keyOf(scope)) ?? 0;
export function watchSwarmInputStop(scope: SwarmInputScope, cancel: () => void): () => void {
  const key = keyOf(scope);
  let set = listeners.get(key);
  if (!set) { set = new Set(); listeners.set(key, set); }
  set.add(cancel);
  return () => { set!.delete(cancel); if (!set!.size) listeners.delete(key); };
}
export function cancelSwarmTerminalInputs(scope: Omit<SwarmInputScope, 'agentId'>, agentIds: readonly string[]): void {
  for (const agentId of agentIds) {
    const key = keyOf({ ...scope, agentId });
    revisions.set(key, (revisions.get(key) ?? 0) + 1);
    for (const cancel of listeners.get(key) ?? []) cancel();
  }
}
