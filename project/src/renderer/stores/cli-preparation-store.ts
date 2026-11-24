import { create } from 'zustand';
import type { CliPreparationProgress } from '../../shared/types';

export const useCliPreparationStore = create<{ active: Record<string, CliPreparationProgress> }>(() => ({ active: {} }));
export function publishCliPreparation(agent: string, progress: CliPreparationProgress | null): void {
  useCliPreparationStore.setState(state => {
    const active = { ...state.active };
    if (progress) active[agent] = progress;
    else delete active[agent];
    return { active };
  });
}
