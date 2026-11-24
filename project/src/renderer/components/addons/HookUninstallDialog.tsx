import React, { useState } from 'react';
import { AddonUninstallDialog } from './AddonUninstallDialog';
import { getHookAddonSnapshot, uninstallHookAddon, loadHookAddons } from '../../lib/addons/service';

export function HookUninstallDialog({ initialIds, onClose, onRemoved, onlyInitial = false }: { initialIds: readonly string[]; onClose: () => void; onRemoved?: (id: string) => void; onlyInitial?: boolean }) {
  const [targets] = useState(() => (getHookAddonSnapshot()?.providers ?? []).filter(row => (!onlyInitial || initialIds.includes(row.id)) && ['current', 'outdated', 'conflict'].includes(row.configuration)).map(row => ({
    id: row.id, label: row.name, detail: !row.cliAvailable ? 'CLI not currently installed; local hook configuration remains.' : undefined,
    disabledReason: row.configuration === 'conflict' ? 'Custom configuration needs review; it will be kept.'
      : row.id === 'opencode' && row.configuration !== 'current' ? 'Plugin differs from this Studio version; review local changes before uninstalling.' : undefined,
  })));
  return <AddonUninstallDialog title="Uninstall hooks" note="Choose the clients to disconnect from Studio. Other hooks and settings are kept. Restart existing agent sessions after changing hooks."
    targets={targets} initialIds={initialIds} onClose={onClose} onRemove={async id => {
      const fresh = await loadHookAddons();
      const row = fresh.providers.find(row => row.id === id);
      if (!fresh.available || !row || !['current', 'outdated'].includes(row.configuration) || (id === 'opencode' && row.configuration !== 'current')) return { ok: false, error: 'This hook changed after selection. Refresh and review it again.' };
      const result = await uninstallHookAddon(id);
      if (result.ok) onRemoved?.(id);
      return result;
    }} />;
}
