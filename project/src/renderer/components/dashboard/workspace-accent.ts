import { useMemo } from 'react';
import { WORKSPACE_ACCENTS } from '../layout/Sidebar';
import { sidebarRows } from '../../stores/sidebar-rows';
import { useEnhancedWorkspaceStore } from '../../stores/enhanced-workspace-store';
import { useOpenWorkspacesStore } from '../../stores/open-workspaces-store';

const LS_COLOURS = 'spale.sidebar.colours';
const LS_ORDER = 'spale.sidebar.order';

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as T;
    return parsed ?? fallback;
  } catch {
    return fallback;
  }
}

export function useWorkspaceAccents(): Record<string, string> {
  const entries = useOpenWorkspacesStore((s) => s.entries);
  const workspaceList = useEnhancedWorkspaceStore((s) => s.workspaceList);
  return useMemo(() => {
    const rows = sidebarRows(entries, workspaceList);
    const order = readJson<string[]>(LS_ORDER, []);
    const colours = readJson<Record<string, string>>(LS_COLOURS, {});
    const byKey = new Map(rows.map((r) => [r.key, r] as const));
    const ordered: typeof rows = [];
    for (const key of Array.isArray(order) ? order : []) {
      const r = byKey.get(key);
      if (r) { ordered.push(r); byKey.delete(key); }
    }
    for (const r of rows) if (byKey.has(r.key)) ordered.push(r);

    const out: Record<string, string> = {};
    ordered.forEach((r, index) => {
      const accent = colours[r.key] ?? WORKSPACE_ACCENTS[index % WORKSPACE_ACCENTS.length];
      if (r.workspaceId) out[r.workspaceId] = accent;
    });
    return out;
  }, [entries, workspaceList]);
}
