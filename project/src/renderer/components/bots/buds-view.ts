import { create } from 'zustand';
import { useDestinationStore } from '../../stores/destination-store';
import type { BudPanelTab } from './BudPanel';

export type BudsHomeTab = 'new' | 'group' | 'schedules';
interface View { tab: BudsHomeTab; groupId: string | null; panel: boolean; drawer: boolean; panelTab: BudPanelTab }

const PANEL_KEY = 'spale.buds.panel';
const panelSaved = (): boolean => { try { return window.localStorage.getItem(PANEL_KEY) !== '0'; } catch { return true; } };

export const useBudsView = create<View>()(() => ({ tab: 'new', groupId: null, panel: typeof window === 'undefined' ? true : panelSaved(), drawer: false, panelTab: 'routines' }));

export function setBudPanel(open: boolean, narrow: boolean): void {
  if (narrow) { useBudsView.setState({ drawer: open }); return; }
  useBudsView.setState({ panel: open });
  try { window.localStorage.setItem(PANEL_KEY, open ? '1' : '0'); } catch { }
}

const page = (): void => useDestinationStore.getState().show('routines');
export function showNewBud(): void { useBudsView.setState({ tab: 'new', groupId: null }); page(); }
export function showGroupForm(groupId: string | null = null): void { useBudsView.setState({ tab: 'group', groupId }); page(); }
export function showSchedules(): void { useBudsView.setState({ tab: 'schedules', groupId: null }); page(); }
