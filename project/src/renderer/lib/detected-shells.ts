import type { DetectedShell } from '../../shared/types';
import { useSettingsStore } from '../stores/settings-store';

let shellsPromise: Promise<DetectedShell[]> | null = null;
export function detectShellsOnce(): Promise<DetectedShell[]> {
  if (!shellsPromise) {
    shellsPromise = (async () => {
      try {
        const list = await window.spalestudio.terminalDetectShells();
        if (!Array.isArray(list)) return [];
        const configured = (useSettingsStore.getState().settings.terminal.defaultShell || '').trim();
        if (!configured) return list;
        const same = (a: string, b: string) => a.replace(/\//g, '\\').toLowerCase() === b.replace(/\//g, '\\').toLowerCase();
        const hit = list.some((s) => same(s.path, configured) || same(s.path.split('\\').pop() || '', configured));
        return hit
          ? list.map((s) => ({ ...s, isDefault: same(s.path, configured) || same(s.path.split('\\').pop() || '', configured) }))
          : list;
      } catch {
        shellsPromise = null;
        return [];
      }
    })();
  }
  return shellsPromise;
}
