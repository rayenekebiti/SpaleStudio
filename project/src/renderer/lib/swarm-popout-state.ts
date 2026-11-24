import { create } from 'zustand';

export interface SwarmPopout {
  win: Window;
  id: string;
  container: HTMLElement;
  rowKey: string;
  scope: string | null;
  projectId: string | null;
}

interface SwarmPopoutState { popout: SwarmPopout | null; opening: boolean }
export const useSwarmPopoutStore = create<SwarmPopoutState>(() => ({ popout: null, opening: false }));

export function swarmPoppedOutElsewhere(rowKey?: string): boolean {
  const { popout, opening } = useSwarmPopoutStore.getState();
  return opening || (!!popout && popout.rowKey !== rowKey);
}
