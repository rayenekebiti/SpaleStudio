import { create } from 'zustand';
import { useDestinationStore } from '../../stores/destination-store';
export type AddonTab = 'skills' | 'hooks' | 'mcp';
export type AddonShelf = 'official' | 'yours';
export const useAddonsNavigation = create<{ tab: AddonTab; shelf: AddonShelf; setTab: (tab: AddonTab) => void; setShelf: (shelf: AddonShelf) => void }>(set => ({
  tab: 'skills', shelf: 'official', setTab: tab => set({ tab }), setShelf: shelf => set({ shelf }),
}));
export function openAddons(tab: AddonTab = 'skills'): void {
  useAddonsNavigation.setState({ tab, shelf: 'official' });
  useDestinationStore.getState().show('skills');
}
