import type { SwarmRole } from './types';

export interface SwarmRosterPreset {
  id: string;
  label: string;
  count: number;
  description: string;
  roles: SwarmRole[];
  recommended?: boolean;
  variantOf?: string;
}

const B = (n: number): SwarmRole[] => Array.from({ length: n }, () => 'builder' as const);

export const SWARM_PRESETS: SwarmRosterPreset[] = [
  {
    id: 'pair-2', label: 'Pair', count: 2,
    description: 'Builder and reviewer',
    roles: ['builder', 'reviewer'],
  },
  {
    id: 'core-3', label: 'Trio', count: 3,
    description: 'Coordinator, builder, reviewer',
    roles: ['coordinator', 'builder', 'reviewer'],
  },
  {
    id: 'recon-3', label: 'Scouting', count: 3,
    description: 'Coordinator, builder, scout',
    roles: ['coordinator', 'builder', 'scout'],
    variantOf: 'core-3',
  },
  {
    id: 'squad-5', label: 'Team', count: 5,
    description: 'Coordinator, 2 builders, scout, reviewer',
    roles: ['coordinator', ...B(2), 'scout', 'reviewer'],
    recommended: true,
  },
  {
    id: 'verify-5', label: 'Verified', count: 5,
    description: 'Coordinator, 2 builders, verifier, reviewer',
    roles: ['coordinator', ...B(2), 'verifier', 'reviewer'],
    variantOf: 'squad-5',
  },
  {
    id: 'crew-8', label: 'Large', count: 8,
    description: 'Coordinator, 4 builders, scout, reviewer, verifier',
    roles: ['coordinator', ...B(4), 'scout', 'reviewer', 'verifier'],
  },
  {
    id: 'full-12', label: 'Largest', count: 12,
    description: 'Coordinator, 6 builders, 2 scouts, 2 reviewers, verifier',
    roles: ['coordinator', ...B(6), 'scout', 'scout', 'reviewer', 'reviewer', 'verifier'],
  },
];

function sameTeam(a: SwarmRole[], b: SwarmRole[]): boolean {
  if (a.length !== b.length) return false;
  const key = (rs: SwarmRole[]) => [...rs].sort().join(',');
  return key(a) === key(b);
}

export function presetOf(roles: SwarmRole[]): SwarmRosterPreset | null {
  return SWARM_PRESETS.find((p) => sameTeam(p.roles, roles)) ?? null;
}

export function rosterRoles(count: number): SwarmRole[] {
  if (count <= 1) return ['builder'];
  const preset = SWARM_PRESETS.find((p) => p.count === count && !p.variantOf);
  if (preset) return [...preset.roles];
  const out: SwarmRole[] = ['coordinator'];
  const rest = count - 1;
  const verifiers = count >= 8 ? 1 : 0;
  const builders = Math.max(1, Math.round(rest * 0.55));
  const spare = Math.max(0, rest - builders - verifiers);
  const scouts = Math.floor(spare / 2);
  const reviewers = Math.max(1, spare - scouts);
  for (let i = 0; i < builders; i++) out.push('builder');
  for (let i = 0; i < scouts; i++) out.push('scout');
  for (let i = 0; i < reviewers; i++) out.push('reviewer');
  for (let i = 0; i < verifiers; i++) out.push('verifier');
  return out.slice(0, count);
}
