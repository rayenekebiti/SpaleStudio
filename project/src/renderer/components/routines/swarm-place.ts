import { SWARM_SNAPSHOT_KEY, snapshotKeyFor } from '../../lib/swarm/snapshot-scope';
import { useSwarmStore } from '../../stores/swarm-store';


const IN_ANOTHER_PROJECT = 'That swarm is in another project. Open that project first.';
const GONE = 'That swarm is no longer in this workspace.';

export function swarmElsewhere(workspaceId: string): boolean {
  const own = snapshotKeyFor(useSwarmStore.getState().hydratedFor);
  try {
    for (let i = 0; i < window.localStorage.length; i += 1) {
      const key = window.localStorage.key(i);
      if (!key || key === own || (key !== SWARM_SNAPSHOT_KEY && !key.startsWith(`${SWARM_SNAPSHOT_KEY}:`))) continue;
      try {
        const saved = JSON.parse(window.localStorage.getItem(key) ?? '{}') as { swarms?: Record<string, unknown> };
        if (saved.swarms?.[workspaceId]) return true;
      } catch { }
    }
  } catch { }
  return false;
}

export function missingSwarmWords(workspaceId: string): string {
  return swarmElsewhere(workspaceId) ? IN_ANOTHER_PROJECT : GONE;
}
