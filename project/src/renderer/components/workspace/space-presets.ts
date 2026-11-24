import { AGENT_CLIS } from '../../../shared/agent-clis';

export type SpacePresetId = 'solo' | 'pair' | 'workbench' | 'swarm';

export interface SpacePreset {
  id: SpacePresetId;
  name: string;
  shells: number;
  what: string;
}

export const SPACE_PRESETS: SpacePreset[] = [
  { id: 'solo', name: 'Solo', shells: 1, what: 'One agent in one terminal.' },
  { id: 'pair', name: 'Pair', shells: 2, what: 'Two of the same agent: one writes, the other reads it back when the first one finishes.' },
  { id: 'workbench', name: 'Workbench', shells: 2, what: 'One agent, and a plain shell for git and tests.' },
  { id: 'swarm', name: 'Swarm', shells: 4, what: 'Four agents, split across the CLIs on this machine.' },
];

export function getSpacePreset(id: string | null | undefined): SpacePreset | undefined {
  return SPACE_PRESETS.find((p) => p.id === id);
}

export function installedCliIds(available: Record<string, boolean> | null): string[] {
  return AGENT_CLIS
    .filter((c) => !c.extra || available?.[c.id] === true)
    .filter((c) => available === null || available[c.id] !== false)
    .map((c) => c.id);
}

export interface PresetShape {
  shells: number;
  allocation: Record<string, number>;
  reviewer: boolean;
  pair: { mainIndex: number; reviewerIndex: number } | null;
}

export function applyPreset(
  preset: SpacePreset,
  available: Record<string, boolean> | null,
): PresetShape {
  const ids = installedCliIds(available);
  const primary = ids[0] ?? 'claude';

  switch (preset.id) {
    case 'solo':
      return { shells: 1, allocation: { [primary]: 1 }, reviewer: false, pair: null };
    case 'pair':
      return { shells: 2, allocation: { [primary]: 2 }, reviewer: true, pair: { mainIndex: 0, reviewerIndex: 1 } };
    case 'workbench':
      return { shells: 2, allocation: { [primary]: 1 }, reviewer: false, pair: null };
    case 'swarm': {
      const shells = 4;
      const across = ids.slice(0, shells);
      if (across.length === 0) return { shells, allocation: { claude: shells }, reviewer: false, pair: null };
      const allocation: Record<string, number> = {};
      const base = Math.floor(shells / across.length);
      let extra = shells % across.length;
      for (const id of across) {
        allocation[id] = base + (extra > 0 ? 1 : 0);
        if (extra > 0) extra -= 1;
      }
      return { shells, allocation, reviewer: false, pair: null };
    }
    default:
      return { shells: preset.shells, allocation: {}, reviewer: false, pair: null };
  }
}
