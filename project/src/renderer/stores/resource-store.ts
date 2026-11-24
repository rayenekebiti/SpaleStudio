import { applyRendererByteBudgets } from '../lib/byte-budget';
import { create } from 'zustand';
import type { ResourceSnapshot, ResourceSettings, ResourceDescriptor } from '../../shared/resource-types';

interface ResourceState {
  snapshot: ResourceSnapshot | null;
  error: string | null;
  refresh: () => Promise<void>;
  configure: (settings: Partial<ResourceSettings>) => Promise<void>;
}
export const useResourceStore = create<ResourceState>((set) => ({
  snapshot: null, error: null,
  refresh: async () => {
    try { set({ snapshot: await window.spalestudio.resourceSnapshot(), error: null }); }
    catch (e) { set({ error: e instanceof Error ? e.message : String(e) }); }
  },
  configure: async (settings) => {
    const snapshot = await window.spalestudio.resourceConfigure(settings);
    set({ snapshot, error: null });
  },
}));
const sources = new Map<string, readonly ResourceDescriptor[]>();
let reportTimer: ReturnType<typeof setTimeout> | null = null;
let started = false;
let receivedAt = 0;
export function reportResources(source: string, resources: readonly ResourceDescriptor[]): void {
  if (resources.length) sources.set(source, resources); else sources.delete(source);
  if (reportTimer || typeof window === 'undefined') return;
  reportTimer = setTimeout(() => {
    reportTimer = null;
    const resources = [...sources.values()].flat();
    void window.spalestudio.resourceReport({ resources }).catch(() => {});
  }, 750);
}
export function startResourceMonitoring(): void {
  if (started || typeof window === 'undefined' || !window.spalestudio) return;
  started = true;
  const unsubscribe = window.spalestudio.onResourceUpdate((snapshot) => {
    receivedAt = Date.now();
    useResourceStore.setState({ snapshot, error: null });
  });
  void useResourceStore.getState().refresh();
  const timer = setInterval(() => {
    if (Date.now() - receivedAt > 20_000) void useResourceStore.getState().refresh();
    if (sources.size) reportResources('heartbeat', []);
  }, 15_000);
  window.addEventListener('pagehide', () => {
    unsubscribe(); clearInterval(timer);
    if (reportTimer) clearTimeout(reportTimer);
    reportTimer = null; sources.clear(); started = false;
  }, { once: true });
}
useResourceStore.subscribe((state, previous) => {
  if (state.snapshot && state.snapshot !== previous.snapshot) applyRendererByteBudgets(state.snapshot.budgets);
});
startResourceMonitoring();
