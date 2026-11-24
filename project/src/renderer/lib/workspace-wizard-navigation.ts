import { useSyncExternalStore } from 'react';

type Origin = { rowKey: string; projectId: string | null; onBack: () => void };
let origin: Origin | null = null;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
const snapshot = () => origin;
const notify = () => { for (const listener of listeners) listener(); };

export function rememberWorkspaceTypeReturn(value: Origin): () => void {
  origin = value; notify();
  return () => { if (origin === value) { origin = null; notify(); } };
}

export function useWorkspaceTypeReturn(rowKey: string | undefined, projectId: string | null): (() => void) | undefined {
  const current = useSyncExternalStore(subscribe, snapshot, snapshot);
  if (!current || current.rowKey !== rowKey || current.projectId !== projectId) return undefined;
  return () => { if (origin !== current) return; origin = null; notify(); current.onBack(); };
}
