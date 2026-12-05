import { create } from 'zustand';

export type DestinationKind = 'dashboard' | 'plugins' | 'skills' | 'chat';

export const DESTINATION_KINDS: DestinationKind[] = ['dashboard', 'plugins', 'skills', 'chat'];

export function isDestinationKind(v: unknown): v is DestinationKind {
  return typeof v === 'string' && (DESTINATION_KINDS as string[]).includes(v);
}

interface DestinationState {
  open: DestinationKind | null;
  show: (kind: DestinationKind) => void;
  toggle: (kind: DestinationKind) => void;
  close: () => void;
  land: () => void;
}

export const useDestinationStore = create<DestinationState>((set, get) => ({
  open: null,
  show: (kind) => set({ open: kind }),
  toggle: (kind) => set({ open: get().open === kind ? null : kind }),
  close: () => set({ open: null }),
  land: () => set({ open: 'dashboard' }),
}));
