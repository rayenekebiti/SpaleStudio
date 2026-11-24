import type { TabSetNode } from 'flexlayout-react';
import { useDockStore } from '../../stores/dock-store';
import { useDestinationStore } from '../../stores/destination-store';


export type Place =
  | 'terminal' | 'board' | 'memory' | 'emulator'
  | 'skills' | 'dashboard' | 'routines' | 'plugins'
  | 'swarm' | 'chat';

export function currentPlace(): Place {
  if (useDestinationStore.getState().open === 'chat') return 'chat';
  const dock = useDockStore.getState();
  const model = dock.model;
  const on = (id: string) => {
    try {
      const n = model.getNodeById(id);
      if (!n) return false;
      const parent = (n as { getParent?: () => TabSetNode | undefined }).getParent?.();
      if (!parent || typeof parent.getSelectedNode !== 'function') return false;
      if (parent.getSelectedNode() !== n) return false;
      const max = model.getMaximizedTabset?.();
      return !max || max.getId() === parent.getId();
    } catch {
      return false;
    }
  };
  if (on('dock_spale_board')) return 'board';
  if (on('dock_spale_memory')) return 'memory';
  if (on('dock_spale_skills')) return 'skills';
  if (on('dock_spale_dashboard')) return 'dashboard';
  if (on('dock_spale_routines')) return 'routines';
  if (on('dock_spale_plugins')) return 'plugins';
  if (on('dock_android_preview')) return 'emulator';
  if (on('dock_spale_swarm')) return 'swarm';
  if (on('dock_spale_chat')) return 'chat';
  return 'terminal';
}

export interface DockFront {
  visible: string[];
  front: string | null;
}

export function dockFront(): DockFront {
  const visible: string[] = [];
  try {
    const model = useDockStore.getState().model;
    const max = model.getMaximizedTabset?.();
    const maxId = max?.getId();
    model.visitNodes((node) => {
      const n = node as unknown as { getType?: () => string; getId?: () => string; getSelectedNode?: () => { getId?: () => string } | undefined };
      if (typeof n.getType !== 'function' || n.getType() !== 'tabset') return;
      const id = n.getId?.();
      if (maxId && id !== maxId) return;
      const selected = n.getSelectedNode?.()?.getId?.();
      if (selected) visible.push(selected);
    });
    const activeSelected = (max ?? model.getActiveTabset?.())?.getSelectedNode?.()?.getId?.();
    const front = activeSelected && visible.includes(activeSelected) ? activeSelected : null;
    return { visible, front };
  } catch {
    return { visible, front: null };
  }
}
