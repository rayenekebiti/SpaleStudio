import type { SwarmRole } from '../swarm/types';

export const PRESENCE_ROLES: readonly SwarmRole[] = ['builder', 'scout', 'reviewer', 'verifier', 'coordinator'];

function hash(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

export function accentRole(agentId: string): SwarmRole {
  return PRESENCE_ROLES[hash(agentId) % PRESENCE_ROLES.length];
}

export function presenceRole(agentId: string, role?: SwarmRole | null): SwarmRole {
  if (role && role !== 'custom') return role;
  return accentRole(agentId);
}
